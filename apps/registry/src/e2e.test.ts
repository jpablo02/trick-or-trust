import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { verifyPersonPresentation } from '@trick-or-trust/seal';
import type { SealContext } from '@trick-or-trust/seal';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import type { Deps } from './deps.js';
import type { GitHubClient } from './github.js';
import { InMemoryStore } from './memory-store.js';
import { parseOfferLink } from './offer.js';
import { createRateLimiter } from './rate-limit.js';
import {
  buildProof,
  createTestWallet,
  fetchNonce,
  redeemCode,
  requestCredential,
} from './test-wallet.js';

// End-to-end issuance, fully offline: stubbed GitHub, fake clock, in-memory store.
// **Validates: Requirements 13.1, 13.2, 13.3, 13.4, 13.5**

const BASE = 'https://registry.example';
const GITHUB_NAME = 'Victor Frankenstein';
const NOW = 1_800_000_000_000;

let config: Config;

beforeAll(async () => {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  const loaded = loadConfig({
    REGISTRY_KEY: JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }),
    GITHUB_CLIENT_ID: 'stub-id',
    GITHUB_CLIENT_SECRET: 'stub-secret',
    PUBLIC_BASE_URL: BASE,
  });
  if (!loaded.ok) throw new Error('config failed');
  config = loaded.value;
});

const github: GitHubClient = {
  authorizeUrl: (state, redirectUri) =>
    `https://github.example/authorize?state=${encodeURIComponent(state)}&r=${encodeURIComponent(redirectUri)}`,
  fetchProfile: () => Promise.resolve({ login: 'frank', name: GITHUB_NAME }),
};

function makeApp() {
  const clock = () => NOW;
  let counter = 0;
  const deps: Deps = {
    config,
    clock,
    random: (n) => {
      counter += 1;
      return new Uint8Array(n).fill(counter % 256);
    },
    store: new InMemoryStore(clock, { maxEntries: 50, maxNonces: 50 }),
    github,
    rateLimiter: createRateLimiter(clock, { limit: 50, windowMs: 60_000, maxClients: 10 }),
    clientAddress: () => '203.0.113.1',
  };
  return { app: createApp(deps, { log: () => {} }), clock };
}

/** Signs in through the stubbed GitHub and returns the pre-authorized code from the offer page. */
async function signInAndGetCode(app: ReturnType<typeof makeApp>['app']): Promise<string> {
  const start = await app.request('/auth/github');
  expect(start.status).toBe(302);
  const state = new URL(start.headers.get('location') ?? '').searchParams.get('state') ?? '';
  const cookie = (start.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

  const cb = await app.request(`/auth/github/callback?code=stub&state=${encodeURIComponent(state)}`, {
    headers: { cookie },
  });
  expect(cb.status).toBe(200);
  const html = await cb.text();
  expect(html).toContain(GITHUB_NAME);

  const href = /<a href="(openid-credential-offer:[^"]+)"/.exec(html)?.[1];
  expect(href).toBeDefined();
  const parsed = parseOfferLink(href!.replace(/&amp;/g, '&'));
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error('offer link did not parse');
  expect(parsed.value.credential_issuer).toBe(BASE);
  return parsed.value.grants['urn:ietf:params:oauth:grant-type:pre-authorized_code']['pre-authorized_code'];
}

async function verifyIssued(credential: string, clock: () => number) {
  const ctx: SealContext = {
    clock,
    nonceStore: { consume: () => Promise.reject(new Error('unused')) },
  };
  return verifyPersonPresentation(
    {
      presentation: credential,
      registryKey: config.registryPublicJwk,
      registryIssuer: config.registryDid,
      revocations: { ids: [] },
    },
    ctx,
  );
}

describe('end-to-end issuance', () => {
  for (const source of ['POST /nonce', 'token response c_nonce'] as const) {
    it(`issues a verifiable Person credential using the nonce from ${source}`, async () => {
      const { app, clock } = makeApp();
      const code = await signInAndGetCode(app);

      const tokenRes = await redeemCode(app, code);
      expect(tokenRes.status).toBe(200);
      const token = (await tokenRes.json()) as { access_token: string; c_nonce: string };

      const nonce = source === 'POST /nonce' ? await fetchNonce(app) : token.c_nonce;

      const wallet = await createTestWallet();
      const proof = await buildProof(wallet, { audience: BASE, now: NOW, nonce });
      const res = await requestCredential(app, { accessToken: token.access_token, proof });
      expect(res.status).toBe(200);
      const { credential } = (await res.json()) as { credential: string };

      const verified = await verifyIssued(credential, clock);
      expect(verified.ok).toBe(true);
      if (!verified.ok) return;
      expect(verified.value.claims.sub).toBe(wallet.did);
      expect(verified.value.claims.iss).toBe(config.registryDid);
      expect(verified.value.disclosed['name']).toBe(GITHUB_NAME);

      // A second redemption of the same code fails.
      const again = await redeemCode(app, code);
      expect(again.status).toBe(400);
      expect(((await again.json()) as { error: string }).error).toBe('invalid_grant');
    });
  }
});
