import * as fc from 'fast-check';
import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import type { Deps } from './deps.js';
import { GitHubError } from './github.js';
import type { GitHubClient } from './github.js';
import { InMemoryStore } from './memory-store.js';
import { createRateLimiter } from './rate-limit.js';
import type { AccessGrant, NonceEntry } from './store.js';
import { PRE_AUTH_GRANT } from './token.js';

// Feature: registry, Property 9: Token endpoint rejects malformed requests with the right OAuth error
// **Validates: Requirements 5.4, 5.5, 9.1, 9.2**

const BASE = 'https://registry.example';
const SEEDED_CODE = 'seeded-code';
let config: Config;

beforeAll(async () => {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  const loaded = loadConfig({
    REGISTRY_KEY: JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }),
    GITHUB_CLIENT_ID: 'id',
    GITHUB_CLIENT_SECRET: 'secret',
    PUBLIC_BASE_URL: BASE,
  });
  if (!loaded.ok) throw new Error('config failed');
  config = loaded.value;
});

const github: GitHubClient = {
  authorizeUrl: (state, redirectUri) => `https://github.example/authorize?state=${state}&r=${redirectUri}`,
  fetchProfile: () => Promise.reject(new GitHubError('stub')),
};

/** Records every grant or nonce write so the test can prove none happened. */
class SpyStore extends InMemoryStore {
  writes = 0;
  override async putAccessGrant(g: AccessGrant): Promise<void> {
    this.writes += 1;
    return super.putAccessGrant(g);
  }
  override async putNonce(n: NonceEntry): Promise<void> {
    this.writes += 1;
    return super.putNonce(n);
  }
}

async function makeApp() {
  const now = 1_000_000;
  const clock = () => now;
  const store = new SpyStore(clock, { maxEntries: 10, maxNonces: 10 });
  await store.putPreAuthCode({ code: SEEDED_CODE, sid: 's1', name: 'Ada', expiresAt: now + 60_000 });
  const deps: Deps = {
    config,
    clock,
    random: (n) => new Uint8Array(n).fill(7),
    store,
    github,
    rateLimiter: createRateLimiter(clock, { limit: 5, windowMs: 60_000, maxClients: 10 }),
    clientAddress: () => '203.0.113.1',
  };
  return { app: createApp(deps, { log: () => {} }), store };
}

interface Case {
  init: RequestInit;
  expected: 'invalid_request' | 'unsupported_grant_type';
}

const FORM = { 'content-type': 'application/x-www-form-urlencoded' };
const JSON_HDR = { 'content-type': 'application/json' };

const badGrant = fc.oneof(
  fc.constant(undefined),
  fc.string().filter((s) => s !== PRE_AUTH_GRANT),
);
const anyGrant = fc.oneof(fc.constant(PRE_AUTH_GRANT), badGrant);
const extra = fc.dictionary(
  fc.stringMatching(/^[a-z_]{1,10}$/).filter((k) => k !== 'grant_type' && k !== 'pre-authorized_code'),
  fc.string({ maxLength: 10 }),
  { maxKeys: 3 },
);
const goodCode = fc.string({ minLength: 1, maxLength: 20 });

function fields(code: string | undefined, grant: string | undefined, more: Record<string, string>) {
  const out: Record<string, string> = { ...more };
  if (code !== undefined) out['pre-authorized_code'] = code;
  if (grant !== undefined) out['grant_type'] = grant;
  return out;
}

const asForm = (o: Record<string, string>): RequestInit => ({
  method: 'POST',
  headers: FORM,
  body: new URLSearchParams(o).toString(),
});
const asJson = (o: Record<string, string>): RequestInit => ({
  method: 'POST',
  headers: JSON_HDR,
  body: JSON.stringify(o),
});
const encoder = fc.constantFrom(asForm, asJson);

const malformedCase: fc.Arbitrary<Case> = fc.oneof(
  // Missing or empty pre-authorized_code, whatever the grant type is.
  fc
    .tuple(encoder, fc.constantFrom<string | undefined>(undefined, ''), anyGrant, extra)
    .map(([enc, code, grant, more]): Case => ({
      init: enc(fields(code, grant, more)),
      expected: 'invalid_request',
    })),
  // Code present, grant_type missing or unsupported.
  fc.tuple(encoder, goodCode, badGrant, extra).map(([enc, code, grant, more]): Case => ({
    init: enc(fields(code, grant, more)),
    expected: 'unsupported_grant_type',
  })),
  // Unparseable or wrongly shaped bodies.
  fc
    .oneof(
      fc.constantFrom('{', '[', 'not json', '{"a":'),
      fc.constantFrom('[]', '"text"', '42', 'null', 'true', '[{"grant_type":"x"}]'),
    )
    .map((body): Case => ({ init: { method: 'POST', headers: JSON_HDR, body }, expected: 'invalid_request' })),
  // Duplicate form parameters.
  fc.string({ minLength: 1, maxLength: 10 }).map((v): Case => ({
    init: {
      method: 'POST',
      headers: FORM,
      body: `pre-authorized_code=${encodeURIComponent(v)}&pre-authorized_code=${encodeURIComponent(v)}&grant_type=${encodeURIComponent(PRE_AUTH_GRANT)}`,
    },
    expected: 'invalid_request',
  })),
  // Unsupported or missing content type.
  fc
    .tuple(fc.constantFrom<string | undefined>(undefined, 'text/plain', 'application/xml', 'multipart/form-data'), goodCode)
    .map(([type, code]): Case => ({
      init: {
        method: 'POST',
        ...(type === undefined ? {} : { headers: { 'content-type': type } }),
        body: new URLSearchParams(fields(code, PRE_AUTH_GRANT, {})).toString(),
      },
      expected: 'invalid_request',
    })),
);

describe('Property 9: Token endpoint rejects malformed requests with the right OAuth error', () => {
  it('returns 400 with the right OAuth error and creates no grant', async () => {
    await fc.assert(
      fc.asyncProperty(malformedCase, async ({ init, expected }) => {
        const { app, store } = await makeApp();
        const res = await app.request('/token', init);
        expect(res.status).toBe(400);
        const body = (await res.json()) as { error?: unknown; error_description?: unknown };
        expect(body.error).toBe(expected);
        expect(typeof body.error_description).toBe('string');
        expect((body.error_description as string).length).toBeGreaterThan(0);
        // No grant or nonce was written, and the seeded code was not consumed.
        expect(store.writes).toBe(0);
        expect(await store.consumePreAuthCode(SEEDED_CODE)).toBeDefined();
      }),
      { numRuns: 150 },
    );
  });
});
