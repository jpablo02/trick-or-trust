import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const sealMock = vi.hoisted(() => ({
  issue: vi.fn(),
  real: undefined as undefined | ((...args: never[]) => unknown),
}));

vi.mock('@trick-or-trust/seal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@trick-or-trust/seal')>();
  sealMock.real = actual.issuePersonCredential as never;
  return { ...actual, issuePersonCredential: sealMock.issue };
});

import { createApp } from './app.js';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import type { Deps } from './deps.js';
import type { GitHubClient } from './github.js';
import { InMemoryStore } from './memory-store.js';
import { createRateLimiter } from './rate-limit.js';
import { buildProof, createTestWallet, redeemForGrant, requestCredential } from './test-wallet.js';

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

beforeEach(() => {
  sealMock.issue.mockReset();
  sealMock.issue.mockImplementation((...args: unknown[]) => (sealMock.real as (...a: unknown[]) => unknown)(...args));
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
  const wallet = await createTestWallet();
  const proof = await buildProof(wallet, { audience: config.baseUrl, now, nonce: grant.cNonce });
  return { app, grant, proof };
}

async function errorOf(res: Response): Promise<string> {
  return ((await res.json()) as { error: string }).error;
}

describe('POST /credential error cases', () => {
  it('rejects an unsupported credential configuration with 400 unsupported_credential_type', async () => {
    const { app, grant, proof } = await setup();
    const res = await requestCredential(app, {
      accessToken: grant.accessToken,
      body: { credential_configuration_id: 'OtherCredential', proof: { proof_type: 'jwt', jwt: proof } },
    });
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe('unsupported_credential_type');
  });

  it('rejects a request without a proof with 400 invalid_proof', async () => {
    const { app, grant } = await setup();
    const res = await requestCredential(app, { accessToken: grant.accessToken });
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toBe('invalid_proof');
  });

  it('accepts the proofs.jwt array form', async () => {
    const { app, grant, proof } = await setup();
    const res = await requestCredential(app, { accessToken: grant.accessToken, proof, useProofsArray: true });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { credential: string };
    expect(typeof body.credential).toBe('string');
  });

  describe('Seal failure mapping', () => {
    it.each(['invalid_input', 'invalid_expiry'])('maps %s to 400 invalid_request', async (reason) => {
      sealMock.issue.mockResolvedValue({ ok: false, reason });
      const { app, grant, proof } = await setup();
      const res = await requestCredential(app, { accessToken: grant.accessToken, proof });
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toBe('invalid_request');
    });

    it.each(['signing_failed', 'something_else'])('maps %s to 500 server_error', async (reason) => {
      sealMock.issue.mockResolvedValue({ ok: false, reason });
      const { app, grant, proof } = await setup();
      const res = await requestCredential(app, { accessToken: grant.accessToken, proof });
      expect(res.status).toBe(500);
      expect(await errorOf(res)).toBe('server_error');
    });
  });
});
