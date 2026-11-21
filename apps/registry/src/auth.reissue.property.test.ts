import fc from 'fast-check';
import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import type { Deps } from './deps.js';
import type { GitHubClient } from './github.js';
import { InMemoryStore } from './memory-store.js';
import { parseOfferLink } from './offer.js';
import { createRateLimiter } from './rate-limit.js';

// Feature: registry, Property 5: Reissued offers invalidate the previous code
// **Validates: Requirements 3.7**

const BASE = 'https://registry.example';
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
  fetchProfile: () => Promise.resolve({ login: 'octo', name: 'Octo Cat' }),
};

function makeApp() {
  const clock = () => 1_000_000;
  let counter = 0;
  // Deterministic but distinct random bytes so every token is unique.
  const random = (n: number): Uint8Array => {
    counter += 1;
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = (counter * 31 + i * 7) & 0xff;
    out[0] = counter & 0xff;
    out[1] = (counter >> 8) & 0xff;
    return out;
  };
  const store = new InMemoryStore(clock, { maxEntries: 1000, maxNonces: 1000 });
  const deps: Deps = {
    config,
    clock,
    random,
    store,
    github,
    rateLimiter: createRateLimiter(clock, { limit: 5, windowMs: 60_000, maxClients: 10 }),
    clientAddress: () => '203.0.113.1',
  };
  return { app: createApp(deps, { log: () => undefined }), store };
}

async function codeFromPage(res: Response): Promise<string> {
  expect(res.status).toBe(200);
  const html = await res.text();
  const m = /href="(openid-credential-offer:[^"]+)"/.exec(html);
  expect(m).not.toBeNull();
  const parsed = parseOfferLink(m![1]!.replace(/&amp;/g, '&'));
  if (!parsed.ok) throw new Error('offer link did not parse');
  return parsed.value.grants['urn:ietf:params:oauth:grant-type:pre-authorized_code']['pre-authorized_code'];
}

describe('Property 5: Reissued offers invalidate the previous code', () => {
  it('only the latest code of a session is redeemable', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 6 }), async (refreshes) => {
        const { app, store } = makeApp();

        const start = await app.request('/auth/github');
        const cookie = /tot_sid=([^;]+)/.exec(start.headers.get('set-cookie') ?? '')![1]!;
        const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
        const headers = { cookie: `tot_sid=${cookie}` };

        const codes: string[] = [];
        const cb = await app.request(`/auth/github/callback?state=${state}&code=gh`, { headers });
        codes.push(await codeFromPage(cb));
        for (let i = 0; i < refreshes; i++) {
          const res = await app.request('/offer/refresh', { method: 'POST', headers });
          codes.push(await codeFromPage(res));
        }

        expect(new Set(codes).size).toBe(codes.length);
        for (const earlier of codes.slice(0, -1)) {
          expect(await store.consumePreAuthCode(earlier)).toBeUndefined();
        }
        const latest = await store.consumePreAuthCode(codes[codes.length - 1]!);
        expect(latest).toBeDefined();
        expect(latest!.name).toBe('Octo Cat');
      }),
      { numRuns: 100 },
    );
  });
});
