import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import type { Deps } from './deps.js';
import type { GitHubClient } from './github.js';
import { InMemoryStore } from './memory-store.js';
import { createRateLimiter } from './rate-limit.js';
import { PRE_AUTH_GRANT } from './token.js';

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

function setup() {
  const now = 1_000_000;
  const clock = () => now;
  let counter = 0;
  const store = new InMemoryStore(clock, { maxEntries: 20, maxNonces: 10 });
  const logs: string[] = [];
  const deps: Deps = {
    config,
    clock,
    random: (n) => {
      counter += 1;
      return new Uint8Array(n).fill(counter);
    },
    store,
    github: {} as GitHubClient,
    rateLimiter: createRateLimiter(clock, { limit: 5, windowMs: 60_000, maxClients: 10 }),
    clientAddress: () => '203.0.113.1',
  };
  const app = createApp(deps, { log: (line) => logs.push(line) });
  return { app, store, logs, now };
}

async function seedCode(s: ReturnType<typeof setup>, code = 'code-1'): Promise<void> {
  await s.store.putPreAuthCode({ code, sid: 'sid-1', name: 'Ada', expiresAt: s.now + 300_000 });
}

function post(app: ReturnType<typeof setup>['app'], code: string, grant = PRE_AUTH_GRANT): Promise<Response> {
  return Promise.resolve(
    app.request('/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: grant, 'pre-authorized_code': code }).toString(),
    }),
  );
}

function expectNoStore(res: Response): void {
  expect(res.headers.get('Cache-Control')).toBe('no-store');
  expect(res.headers.get('Pragma')).toBe('no-cache');
}

describe('POST /token response', () => {
  it('returns the success shape with 300 s lifetimes', async () => {
    const s = setup();
    await seedCode(s);
    const res = await post(s.app, 'code-1');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(
      ['access_token', 'c_nonce', 'c_nonce_expires_in', 'expires_in', 'token_type'].sort(),
    );
    expect(body['token_type']).toBe('Bearer');
    expect(body['expires_in']).toBe(300);
    expect(body['c_nonce_expires_in']).toBe(300);
    expect(typeof body['access_token']).toBe('string');
    expect(typeof body['c_nonce']).toBe('string');
    expect(body['access_token']).not.toBe(body['c_nonce']);
  });

  it('sends no-store and no-cache headers on success', async () => {
    const s = setup();
    await seedCode(s);
    expectNoStore(await post(s.app, 'code-1'));
  });

  it('sends no-store and no-cache headers on error responses', async () => {
    const s = setup();
    await seedCode(s);
    const unknownCode = await post(s.app, 'nope');
    expect(unknownCode.status).toBe(400);
    expectNoStore(unknownCode);

    const badGrant = await post(s.app, 'code-1', 'password');
    expect(badGrant.status).toBe(400);
    expectNoStore(badGrant);

    const malformed = await s.app.request('/token', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'x',
    });
    expect(malformed.status).toBe(400);
    expectNoStore(malformed);

    const reused = await (async () => {
      expect((await post(s.app, 'code-1')).status).toBe(200);
      return post(s.app, 'code-1');
    })();
    expect(reused.status).toBe(400);
    expectNoStore(reused);
  });

  it('does not write tokens or codes to the log', async () => {
    const s = setup();
    await seedCode(s, 'secret-code-value');
    const res = await post(s.app, 'secret-code-value');
    const body = (await res.json()) as { access_token: string; c_nonce: string };
    await post(s.app, 'secret-code-value');
    expect(s.logs.length).toBeGreaterThan(0);
    const all = s.logs.join('\n');
    expect(all).not.toContain(body.access_token);
    expect(all).not.toContain(body.c_nonce);
    expect(all).not.toContain('secret-code-value');
    expect(s.logs[0]).toBe('POST /token 200');
  });
});
