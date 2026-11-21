// Feature: registry, Property 14: A fresh nonce from either source is accepted exactly once
// **Validates: Requirements 5.1, 6.5, 7.3, 7.11, 12.5**
import { exportJWK, generateKeyPair } from 'jose';
import * as fc from 'fast-check';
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

async function setup(name: string) {
  const now = 1_700_000_000_000;
  const clock = () => now;
  let counter = 0;
  const store = new InMemoryStore(clock, { maxEntries: 50, maxNonces: 30 });
  const deps: Deps = {
    config,
    clock,
    random: (n) => {
      counter += 1;
      return new Uint8Array(n).fill(counter % 256).map((b, i) => (b + i + Math.floor(counter / 256)) % 256);
    },
    store,
    github: {} as GitHubClient,
    rateLimiter: createRateLimiter(clock, { limit: 1000, windowMs: 60_000, maxClients: 10 }),
    clientAddress: () => '203.0.113.1',
  };
  const app = createApp(deps, { log: () => {} });
  await store.putPreAuthCode({ code: 'c1', sid: 's', name, expiresAt: now + 300_000 });
  const grant = await redeemForGrant(app, 'c1');
  return { app, now, grant };
}

const nameArb = fc
  .string({ minLength: 1, maxLength: 40 })
  .filter((s) => s.trim().length > 0 && s === s.trim());

describe('Property 14: a fresh nonce from either source is accepted exactly once', () => {
  it('accepts a valid first proof, and every invalid_nonce hands out a fresh nonce that works once', async () => {
    await fc.assert(
      fc.asyncProperty(
        nameArb,
        fc.constantFrom('post-nonce' as const, 'token-response' as const),
        fc.integer({ min: 0, max: 3 }),
        async (name, source, rejections) => {
          const { app, now, grant } = await setup(name);
          const wallet = await createTestWallet();
          const aud = config.baseUrl;
          const first = source === 'post-nonce' ? await fetchNonce(app) : grant.cNonce;

          let nonce = first;
          if (rejections > 0) {
            // Present never-issued nonces; each rejection must carry a fresh, different nonce.
            let rejected = '';
            for (let i = 0; i < rejections; i += 1) {
              rejected = `never-issued-${i}-${name}`;
              const bad = await buildProof(wallet, { audience: aud, now, nonce: rejected });
              const res = await requestCredential(app, { accessToken: grant.accessToken, proof: bad });
              expect(res.status).toBe(400);
              const err = (await res.json()) as { error: string; c_nonce?: unknown; c_nonce_expires_in?: unknown };
              expect(err.error).toBe('invalid_nonce');
              expect(typeof err.c_nonce).toBe('string');
              expect(err.c_nonce).not.toBe(rejected);
              expect(typeof err.c_nonce_expires_in).toBe('number');
              expect(err.c_nonce_expires_in as number).toBeGreaterThan(0);
              nonce = err.c_nonce as string;
            }
          }

          // The nonce (initial or the last fresh one) is accepted once while the token lives.
          const proof = await buildProof(wallet, { audience: aud, now, nonce });
          const ok = await requestCredential(app, { accessToken: grant.accessToken, proof });
          expect(ok.status).toBe(200);
          const body = (await ok.json()) as { credential?: unknown };
          expect(typeof body.credential).toBe('string');

          // Exactly once: the same nonce cannot be used again.
          const again = await requestCredential(app, { accessToken: grant.accessToken, proof });
          expect(again.status).not.toBe(200);
        },
      ),
      { numRuns: 100 },
    );
  });
});
