import fc from 'fast-check';
import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { verifyPersonPresentation } from '@trick-or-trust/seal';
import type { SealContext } from '@trick-or-trust/seal';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import { CREDENTIAL_TTL_MS } from './constants.js';
import type { Deps } from './deps.js';
import type { GitHubClient } from './github.js';
import { InMemoryStore } from './memory-store.js';
import { createRateLimiter } from './rate-limit.js';
import { buildProof, createTestWallet, redeemForGrant, requestCredential } from './test-wallet.js';

// Feature: registry, Property 17: Credential subject, name and expiry
// **Validates: Requirements 7.1, 7.12, 12.8, 13.2**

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

const verifiedName = fc.string({ minLength: 1, maxLength: 256 });
const issueTime = fc.integer({ min: 1_000_000_000_000, max: 4_000_000_000_000 });

describe('Feature: registry, Property 17: Credential subject, name and expiry', () => {
  it('binds the credential to the proof key, the Verified_Name and now + 365 days', async () => {
    await fc.assert(
      fc.asyncProperty(verifiedName, issueTime, async (name, now) => {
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
          rateLimiter: createRateLimiter(clock, { limit: 50, windowMs: 60_000, maxClients: 10 }),
          clientAddress: () => '203.0.113.1',
        };
        const app = createApp(deps, { log: () => {} });
        await store.putPreAuthCode({ code: 'code', sid: 's', name, expiresAt: now + 300_000 });
        const grant = await redeemForGrant(app, 'code');

        const wallet = await createTestWallet();
        const proof = await buildProof(wallet, { audience: config.baseUrl, now, nonce: grant.cNonce });
        const res = await requestCredential(app, { accessToken: grant.accessToken, proof });
        expect(res.status).toBe(200);
        const { credential } = (await res.json()) as { credential: string };

        const ctx: SealContext = {
          clock,
          nonceStore: { consume: () => Promise.reject(new Error('unused')) },
        };
        const verified = await verifyPersonPresentation(
          {
            presentation: credential,
            registryKey: config.registryPublicJwk,
            registryIssuer: config.registryDid,
            revocations: { ids: [] },
          },
          ctx,
        );
        expect(verified.ok).toBe(true);
        if (!verified.ok) return;
        expect(verified.value.claims.sub).toBe(wallet.did);
        expect(verified.value.disclosed['name']).toBe(name);
        expect(verified.value.claims.iat).toBe(Math.floor(now / 1000));
        expect(verified.value.claims.exp).toBe(Math.floor((now + CREDENTIAL_TTL_MS) / 1000));
        expect(verified.value.claims.exp - verified.value.claims.iat).toBe(365 * 86_400);
      }),
      { numRuns: 100 },
    );
  });
});
