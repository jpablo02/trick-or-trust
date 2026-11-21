import fc from 'fast-check';
import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import type { Deps } from './deps.js';
import type { GitHubClient } from './github.js';
import { InMemoryStore } from './memory-store.js';
import { createRateLimiter } from './rate-limit.js';
import { buildProof, createTestWallet, fetchNonce, redeemForGrant, requestCredential } from './test-wallet.js';

let config: Config;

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

const START = 1_700_000_000_000;

function setup() {
  let now = START;
  const clock = () => now;
  let counter = 0;
  const store = new InMemoryStore(clock, { maxEntries: 50, maxNonces: 50 });
  const deps: Deps = {
    config,
    clock,
    random: (n) => {
      counter += 1;
      return new Uint8Array(n).fill(counter % 256);
    },
    store,
    github: {} as GitHubClient,
    rateLimiter: createRateLimiter(clock, { limit: 500, windowMs: 60_000, maxClients: 10 }),
    clientAddress: () => '203.0.113.1',
  };
  const app = createApp(deps, { log: () => {} });
  let codes = 0;
  const grant = async () => {
    codes += 1;
    const code = `code-${codes}`;
    await store.putPreAuthCode({ code, sid: 's', name: 'Ada', expiresAt: now + 300_000 });
    return redeemForGrant(app, code);
  };
  return { app, grant, advance: (ms: number) => (now += ms), now: () => now };
}

type Source = 'nonce_endpoint' | 'token_response';
type Kind = 'reused' | 'expired' | 'unissued';

describe('Feature: registry, Property 13: Reused, expired and unissued nonces are rejected', () => {
  it('rejects the nonce with invalid_nonce, issues nothing and keeps the access token usable', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Kind>('reused', 'expired', 'unissued'),
        fc.constantFrom<Source>('nonce_endpoint', 'token_response'),
        fc.integer({ min: 300_000, max: 3_600_000 }),
        fc.stringMatching(/^[A-Za-z0-9]{1,40}$/),
        async (kind, source, elapsed, junk) => {
          const env = setup();
          const wallet = await createTestWallet();
          const other = await createTestWallet();
          const obtainNonce = async (): Promise<string> =>
            source === 'nonce_endpoint' ? fetchNonce(env.app) : (await env.grant()).cNonce;

          let badNonce: string;
          if (kind === 'unissued') {
            badNonce = `never-${junk}`;
          } else if (kind === 'expired') {
            badNonce = await obtainNonce();
            env.advance(elapsed);
          } else {
            // Reused: a different valid grant burns the nonce first.
            badNonce = await obtainNonce();
            const burner = await env.grant();
            const first = await buildProof(other, { audience: config.baseUrl, now: env.now(), nonce: badNonce });
            const burned = await requestCredential(env.app, { accessToken: burner.accessToken, proof: first });
            expect(burned.status).toBe(200);
          }

          const victim = await env.grant();
          const proof = await buildProof(wallet, { audience: config.baseUrl, now: env.now(), nonce: badNonce });
          const res = await requestCredential(env.app, { accessToken: victim.accessToken, proof });
          expect(res.status).toBe(400);
          const body = (await res.json()) as Record<string, unknown>;
          expect(body['error']).toBe('invalid_nonce');
          expect(body['credential']).toBeUndefined();
          expect(body['credentials']).toBeUndefined();

          // The Access_Token is still usable with a fresh nonce.
          const fresh = await fetchNonce(env.app);
          const retry = await buildProof(wallet, { audience: config.baseUrl, now: env.now(), nonce: fresh });
          const ok = await requestCredential(env.app, { accessToken: victim.accessToken, proof: retry });
          expect(ok.status).toBe(200);
        },
      ),
      { numRuns: 100 },
    );
  });
});
