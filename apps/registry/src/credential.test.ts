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

async function setup() {
  const now = 1_700_000_000_000;
  const clock = () => now;
  let counter = 0;
  const store = new InMemoryStore(clock, { maxEntries: 20, maxNonces: 10 });
  const deps: Deps = {
    config,
    clock,
    random: (n) => {
      counter += 1;
      return new Uint8Array(n).fill(counter);
    },
    store,
    github: {} as GitHubClient,
    rateLimiter: createRateLimiter(clock, { limit: 50, windowMs: 60_000, maxClients: 10 }),
    clientAddress: () => '203.0.113.1',
  };
  const app = createApp(deps, { log: () => {} });
  await store.putPreAuthCode({ code: 'c1', sid: 's', name: 'Ada', expiresAt: now + 300_000 });
  const grant = await redeemForGrant(app, 'c1');
  return { app, now, grant };
}

describe('POST /credential', () => {
  it('issues a credential once and burns the token and nonce', async () => {
    const { app, now, grant } = await setup();
    const wallet = await createTestWallet();
    const proof = await buildProof(wallet, { audience: config.baseUrl, now, nonce: grant.cNonce });
    const res = await requestCredential(app, { accessToken: grant.accessToken, proof });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { credential: string; credentials: { credential: string }[] };
    expect(body.credentials[0]?.credential).toBe(body.credential);

    const again = await requestCredential(app, { accessToken: grant.accessToken, proof });
    expect(again.status).toBe(401);
  });

  it('answers a bad nonce with a fresh c_nonce that works on retry', async () => {
    const { app, now, grant } = await setup();
    const wallet = await createTestWallet();
    const bad = await buildProof(wallet, { audience: config.baseUrl, now, nonce: 'never-issued' });
    const res = await requestCredential(app, { accessToken: grant.accessToken, proof: bad });
    expect(res.status).toBe(400);
    const err = (await res.json()) as { error: string; c_nonce: string; c_nonce_expires_in: number };
    expect(err.error).toBe('invalid_nonce');
    const retry = await buildProof(wallet, { audience: config.baseUrl, now, nonce: err.c_nonce });
    const ok = await requestCredential(app, { accessToken: grant.accessToken, proof: retry, useProofsArray: true });
    expect(ok.status).toBe(200);
  });

  it('rejects missing bearer, foreign signer and wrong configuration', async () => {
    const { app, now, grant } = await setup();
    const wallet = await createTestWallet();
    const nonce = await fetchNonce(app);
    const good = await buildProof(wallet, { audience: config.baseUrl, now, nonce });
    expect((await requestCredential(app, { proof: good })).status).toBe(401);
    const forged = await buildProof(wallet, { audience: config.baseUrl, now, nonce, mutation: 'wrong_signer' });
    const r1 = await requestCredential(app, { accessToken: grant.accessToken, proof: forged });
    expect(((await r1.json()) as { error: string }).error).toBe('invalid_proof');
    const r2 = await requestCredential(app, { accessToken: grant.accessToken, body: { format: 'x' } });
    expect(((await r2.json()) as { error: string }).error).toBe('unsupported_credential_type');
  });
});
