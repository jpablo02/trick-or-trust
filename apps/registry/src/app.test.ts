import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { CSP, createApp } from './app.js';
import { MAX_BODY } from './constants.js';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import type { Deps } from './deps.js';
import { GitHubError } from './github.js';
import type { GitHubClient } from './github.js';
import { InMemoryStore } from './memory-store.js';
import { authServerMetadata, issuerMetadata } from './metadata.js';
import { createRateLimiter } from './rate-limit.js';

const BASE = 'https://registry.example';
let config: Config;
let privateD: string;

beforeAll(async () => {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  privateD = jwk.d!;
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
  fetchProfile: () => Promise.reject(new GitHubError('stub')),
};

function makeApp(configOverride?: Config) {
  const now = 1_000_000;
  const clock = () => now;
  const logs: string[] = [];
  const deps: Deps = {
    config: configOverride ?? config,
    clock,
    random: (n) => new Uint8Array(n).fill(7),
    store: new InMemoryStore(clock, { maxEntries: 10, maxNonces: 10 }),
    github,
    rateLimiter: createRateLimiter(clock, { limit: 5, windowMs: 60_000, maxClients: 10 }),
    clientAddress: () => '203.0.113.1',
  };
  return { app: createApp(deps, { log: (l) => logs.push(l) }), logs };
}

describe('app skeleton', () => {
  it('returns a JSON 404 for unknown paths', async () => {
    const { app } = makeApp();
    const res = await app.request('/nope');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(((await res.json()) as { error: string }).error).toBe('not_found');
  });

  it('returns 405 with Allow for a known path and a wrong method', async () => {
    const { app } = makeApp();
    const res = await app.request('/', { method: 'POST' });
    expect(res.status).toBe(405);
    const allow = res.headers.get('allow') ?? '';
    expect(allow).toContain('GET');
    expect(((await res.json()) as { error: string }).error).toBe('method_not_allowed');

    const res2 = await app.request('/registry-key', { method: 'DELETE' });
    expect(res2.status).toBe(405);
    expect(res2.headers.get('allow')).toContain('GET');
  });

  it('returns 413 for bodies over the limit', async () => {
    const { app } = makeApp();
    const body = 'x'.repeat(MAX_BODY + 1);
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'content-length': String(body.length), 'content-type': 'text/plain' },
      body,
    });
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toBe('payload_too_large');
  });

  it('does not reject a body at the limit', async () => {
    const { app } = makeApp();
    const body = 'x'.repeat(MAX_BODY);
    const res = await app.request('/', {
      method: 'POST',
      headers: { 'content-length': String(body.length) },
      body,
    });
    expect(res.status).toBe(405);
  });

  it('returns a generic 500 without stack or message when a dependency throws', async () => {
    const secret = 'boom-secret-detail';
    const broken = {
      ...config,
      get registryPublicJwk(): never {
        throw new Error(secret);
      },
    } as Config;
    const { app, logs } = makeApp(broken);
    const res = await app.request('/registry-key');
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ error: 'server_error' });
    expect(text).not.toContain(secret);
    expect(text).not.toMatch(/\bat\s.+\(|\.ts:\d+|stack/i);
    expect(logs.join('\n')).not.toContain(secret);
  });

  it('serves the sign-in page as HTML with the CSP header', async () => {
    const { app } = makeApp();
    const res = await app.request('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('content-security-policy')).toBe(CSP);
    const html = await res.text();
    expect(html).toContain('/auth/github');
    expect(html).not.toContain('<script');
  });

  it('sets security headers on error responses too', async () => {
    const { app } = makeApp();
    const res = await app.request('/nope');
    expect(res.headers.get('content-security-policy')).toBe(CSP);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('serves the theme stylesheet', async () => {
    const { app } = makeApp();
    const res = await app.request('/static/theme.css');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/css');
  });

  it('serves issuer and authorization server metadata derived from the base URL', async () => {
    const { app } = makeApp();
    const issuer = await app.request('/.well-known/openid-credential-issuer');
    expect(issuer.status).toBe(200);
    expect(await issuer.json()).toEqual(issuerMetadata(BASE));
    const auth = await app.request('/.well-known/oauth-authorization-server');
    expect(auth.status).toBe(200);
    expect(await auth.json()).toEqual(authServerMetadata(BASE));
  });

  it('serves the registry key document without private material', async () => {
    const { app } = makeApp();
    const res = await app.request('/registry-key');
    expect(res.status).toBe(200);
    const text = await res.text();
    const doc = JSON.parse(text) as { did: string; jwk: Record<string, unknown> };
    expect(doc.did).toBe(config.registryDid);
    expect(Object.keys(doc.jwk).sort()).toEqual(['crv', 'kty', 'x', 'y']);
    expect(text).not.toContain(privateD);
  });

  it('logs method, path and status only', async () => {
    const { app, logs } = makeApp();
    await app.request('/nope?secret=abc');
    expect(logs).toEqual(['GET /nope 404']);
  });
});
