import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportJWK, generateKeyPair } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signRevocationList } from '@trick-or-trust/seal';
import { CORS_PATHS, createApp } from './app.js';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import type { Deps } from './deps.js';
import { GitHubError } from './github.js';
import { InMemoryStore } from './memory-store.js';
import { createRateLimiter } from './rate-limit.js';
import { openRevocationStore } from './revocation-store.js';
import { createTestWallet, type TestWallet } from './test-wallet.js';

const ORIGIN = 'https://wallet.example';
let config: Config;
let owner: TestWallet;
const dirs: string[] = [];

beforeAll(async () => {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  const loaded = loadConfig({
    REGISTRY_KEY: JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }),
    GITHUB_CLIENT_ID: 'id',
    GITHUB_CLIENT_SECRET: 'secret',
    PUBLIC_BASE_URL: 'https://registry.example',
    REGISTRY_ALLOWED_ORIGINS: ORIGIN,
  });
  if (!loaded.ok) throw new Error('config failed');
  config = loaded.value;
  owner = await createTestWallet();
});
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

async function openApp(dataDir: string | undefined, logs: string[] = []) {
  const clock = () => 1_000_000;
  const revocations = dataDir === undefined ? undefined : await openRevocationStore(dataDir);
  const deps: Deps = {
    ...(revocations === undefined ? {} : { revocations }),
    config,
    clock,
    random: (n) => new Uint8Array(n).fill(7),
    store: new InMemoryStore(clock, { maxEntries: 10, maxNonces: 10 }),
    github: {
      authorizeUrl: () => 'https://github.example/authorize',
      fetchProfile: () => Promise.reject(new GitHubError('stub')),
    },
    rateLimiter: createRateLimiter(clock, { limit: 1000, windowMs: 60_000, maxClients: 10 }),
    clientAddress: () => '203.0.113.1',
  };
  return createApp(deps, { log: (l) => logs.push(l) });
}

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ttt-revroutes-'));
  dirs.push(dir);
  return dir;
}

async function sign(version: number, ids: string[] = []): Promise<string> {
  const signed = await signRevocationList(
    { ownerKey: owner.privateJwk, ownerDid: owner.did, ids, version },
    { clock: () => 1_700_000_000_000 },
  );
  if (!signed.ok) throw new Error('test: could not sign list');
  return signed.value.jws;
}

const put = (app: Awaited<ReturnType<typeof openApp>>, body: unknown) =>
  app.request('/v1/revocations', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const get = (app: Awaited<ReturnType<typeof openApp>>, did: string) =>
  app.request(`/v1/revocations?did=${encodeURIComponent(did)}`);

describe('/v1/revocations', () => {
  it('lists the path in CORS_PATHS and answers a preflight for an allowed origin', async () => {
    expect(CORS_PATHS.has('/v1/revocations')).toBe(true);
    const app = await openApp(await tempDir());
    const res = await app.request('/v1/revocations', {
      method: 'OPTIONS',
      headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'PUT' },
    });
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(res.headers.get('access-control-allow-methods')).toContain('PUT');
  });

  it('publishes and serves a list, with security headers and no DID in the log', async () => {
    const logs: string[] = [];
    const app = await openApp(await tempDir(), logs);
    const jws = await sign(1, ['a']);
    const res = await put(app, { jws });
    expect(res.status).toBe(204);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const same = await put(app, { jws });
    expect(same.status).toBe(204);
    const got = await get(app, owner.did);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual({ jws });
    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) expect(line).not.toContain(owner.did);
  });

  it('answers 409 with the stored version for a version that is not higher', async () => {
    const app = await openApp(await tempDir());
    expect((await put(app, { jws: await sign(3) })).status).toBe(204);
    const res = await put(app, { jws: await sign(2) });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { stored: number }).stored).toBe(3);
  });

  it('answers 404 for an unknown DID and 400 for a bad DID', async () => {
    const app = await openApp(await tempDir());
    expect((await get(app, owner.did)).status).toBe(404);
    expect((await get(app, 'did:web:example.com')).status).toBe(400);
    expect((await app.request('/v1/revocations')).status).toBe(400);
  });

  it('answers 400 for an invalid body or list', async () => {
    const app = await openApp(await tempDir());
    expect((await put(app, 'not json')).status).toBe(400);
    expect((await put(app, { jws: 5 })).status).toBe(400);
    expect((await put(app, { jws: 'a.b.c' })).status).toBe(400);
    const tampered = (await sign(1)).slice(0, -4) + 'AAAA';
    expect((await put(app, { jws: tampered })).status).toBe(400);
  });

  it('accepts a body above 16 KiB up to 100 KiB and rejects more', async () => {
    const app = await openApp(await tempDir());
    const padded = JSON.stringify({ jws: 'x'.repeat(20 * 1024) });
    expect((await put(app, padded)).status).toBe(400); // read in full, then judged invalid
    const huge = JSON.stringify({ jws: 'x'.repeat(101 * 1024) });
    expect((await put(app, huge)).status).toBe(413);
  });

  it('answers 503 on both routes when no data directory is configured', async () => {
    const app = await openApp(undefined);
    expect((await put(app, { jws: await sign(1) })).status).toBe(503);
    expect((await get(app, owner.did)).status).toBe(503);
  });

  it('keeps the list across a restart', async () => {
    const dir = await tempDir();
    const jws = await sign(7, ['x', 'y']);
    expect((await put(await openApp(dir), { jws })).status).toBe(204);
    const restarted = await openApp(dir);
    const got = await get(restarted, owner.did);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual({ jws });
    expect((await put(restarted, { jws: await sign(7, ['x', 'y']) })).status).toBe(204);
  });

  it('answers 405 with Allow for other methods', async () => {
    const app = await openApp(await tempDir());
    const res = await app.request('/v1/revocations', { method: 'POST' });
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toContain('PUT');
  });
});
