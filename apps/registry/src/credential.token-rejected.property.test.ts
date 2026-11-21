// Feature: registry, Property 18: Invalid or consumed Access_Tokens are rejected
// **Validates: Requirements 7.2, 7.8**
import { exportJWK, generateKeyPair } from 'jose';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import { ACCESS_TTL_MS } from './constants.js';
import type { Deps } from './deps.js';
import type { GitHubClient } from './github.js';
import { InMemoryStore } from './memory-store.js';
import { createRateLimiter } from './rate-limit.js';
import { buildProof, createTestWallet, fetchNonce, redeemForGrant } from './test-wallet.js';

let config: Config;
const START = 1_700_000_000_000;

beforeAll(async () => {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  const loaded = loadConfig({
    REGISTRY_KEY: JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }),
    GITHUB_CLIENT_ID: 'id',
    GITHUB_CLIENT_SECRET: 'secret',
    PUBLIC_BASE_URL: 'https://registry.example',
  });
  if (!loaded.ok) throw new Error('config failed');
  config = loaded.value;
});

async function setup() {
  let now = START;
  const clock = () => now;
  let counter = 0;
  const store = new InMemoryStore(clock, { maxEntries: 20, maxNonces: 10 });
  const deps: Deps = {
    config,
    clock,
    random: (n) => {
      counter += 1;
      return new Uint8Array(n).fill(counter % 256);
    },
    store,
    github: {} as GitHubClient,
    rateLimiter: createRateLimiter(clock, { limit: 1000, windowMs: 60_000, maxClients: 10 }),
    clientAddress: () => '203.0.113.1',
  };
  const app = createApp(deps, { log: () => {} });
  await store.putPreAuthCode({ code: 'c1', sid: 's', name: 'Ada', expiresAt: now + 300_000 });
  const grant = await redeemForGrant(app, 'c1');
  return { app, grant, advance: (ms: number) => (now += ms), now: () => now };
}

type Case =
  | { kind: 'missing' }
  | { kind: 'malformed'; header: string }
  | { kind: 'unknown'; token: string }
  | { kind: 'expired'; extraMs: number }
  | { kind: 'consumed' };

const caseArb: fc.Arbitrary<Case> = fc.oneof(
  fc.constant<Case>({ kind: 'missing' }),
  fc.constantFrom('Bearer', 'Bearer ', 'Basic abc', 'Token xyz', 'abc', 'Bearer a b').map((header): Case => ({
    kind: 'malformed',
    header,
  })),
  fc.stringMatching(/^[A-Za-z0-9_-]{1,64}$/).map((token): Case => ({ kind: 'unknown', token })),
  fc.integer({ min: 0, max: 10 * 60_000 }).map((extraMs): Case => ({ kind: 'expired', extraMs })),
  fc.constant<Case>({ kind: 'consumed' }),
);

describe('Property 18: Invalid or consumed Access_Tokens are rejected', () => {
  it('answers 401 invalid_token and issues no credential', async () => {
    const wallet = await createTestWallet();
    await fc.assert(
      fc.asyncProperty(caseArb, async (c) => {
        const ctx = await setup();
        let authorization: string | undefined;
        switch (c.kind) {
          case 'missing':
            break;
          case 'malformed':
            authorization = c.header;
            break;
          case 'unknown':
            // A generated token could collide with the real one only by astronomically bad luck.
            fc.pre(c.token !== ctx.grant.accessToken);
            authorization = `Bearer ${c.token}`;
            break;
          case 'expired':
            ctx.advance(ACCESS_TTL_MS + c.extraMs);
            authorization = `Bearer ${ctx.grant.accessToken}`;
            break;
          case 'consumed': {
            const nonce = await fetchNonce(ctx.app);
            const proof = await buildProof(wallet, { audience: config.baseUrl, now: ctx.now(), nonce });
            const first = await send(ctx.app, `Bearer ${ctx.grant.accessToken}`, proof);
            expect(first.status).toBe(200);
            authorization = `Bearer ${ctx.grant.accessToken}`;
            break;
          }
        }
        const nonce = await fetchNonce(ctx.app);
        const proof = await buildProof(wallet, { audience: config.baseUrl, now: ctx.now(), nonce });
        const res = await send(ctx.app, authorization, proof);
        const text = await res.text();
        expect(res.status).toBe(401);
        const body = JSON.parse(text) as Record<string, unknown>;
        expect(body['error']).toBe('invalid_token');
        expect(body['credential']).toBeUndefined();
        expect(body['credentials']).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });

  it('rejects an Access_Token that is exactly 5 minutes old', async () => {
    const ctx = await setup();
    const wallet = await createTestWallet();
    ctx.advance(ACCESS_TTL_MS);
    const nonce = await fetchNonce(ctx.app);
    const proof = await buildProof(wallet, { audience: config.baseUrl, now: ctx.now(), nonce });
    const res = await send(ctx.app, `Bearer ${ctx.grant.accessToken}`, proof);
    expect(res.status).toBe(401);
  });
});

function send(app: { request: (i: string, init?: RequestInit) => Response | Promise<Response> }, authorization: string | undefined, proof: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (authorization !== undefined) headers['authorization'] = authorization;
  return Promise.resolve(
    app.request('/credential', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        credential_configuration_id: 'PersonCredential',
        proof: { proof_type: 'jwt', jwt: proof },
      }),
    }),
  );
}
