import { beforeAll, describe, expect, it } from 'vitest';
import { makeCorsAppFactory } from './cors.fixture.js';
import { loadConfig } from './config.js';

const WALLET = 'http://localhost:5173';
const WALLET_ROUTES: Array<[string, string]> = [
  ['GET', '/.well-known/openid-credential-issuer'],
  ['GET', '/.well-known/oauth-authorization-server'],
  ['POST', '/nonce'],
  ['POST', '/token'],
  ['POST', '/credential'],
];
const PAGES: Array<[string, string]> = [
  ['GET', '/'],
  ['GET', '/auth/github'],
  ['POST', '/offer/refresh'],
  ['GET', '/static/theme.css'],
];

let makeApp: Awaited<ReturnType<typeof makeCorsAppFactory>>;
beforeAll(async () => {
  makeApp = await makeCorsAppFactory();
});

const cors = (res: Response) => [...res.headers.keys()].filter((k) => k.startsWith('access-control-'));

describe('Registry CORS', () => {
  it.each(WALLET_ROUTES)('answers preflight for %s %s from the allowed origin', async (method, path) => {
    const res = await makeApp([WALLET]).request(path, {
      method: 'OPTIONS',
      headers: {
        Origin: WALLET,
        'Access-Control-Request-Method': method,
        'Access-Control-Request-Headers': 'content-type, authorization',
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(WALLET);
    expect(res.headers.get('access-control-allow-methods')).toContain(method);
    const allowHeaders = res.headers.get('access-control-allow-headers')?.toLowerCase() ?? '';
    expect(allowHeaders).toContain('content-type');
    expect(allowHeaders).toContain('authorization');
    expect(res.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('adds the allow-origin header to real responses, including errors, never a wildcard', async () => {
    const app = makeApp([WALLET]);
    const ok = await app.request('/.well-known/openid-credential-issuer', { headers: { Origin: WALLET } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('access-control-allow-origin')).toBe(WALLET);
    const err = await app.request('/token', { method: 'POST', headers: { Origin: WALLET } });
    expect(err.status).toBeGreaterThanOrEqual(400);
    expect(err.headers.get('access-control-allow-origin')).toBe(WALLET);
    expect(err.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('emits no CORS headers for an origin that is not on the list', async () => {
    const app = makeApp([WALLET]);
    for (const o of ['http://localhost:5174', 'https://localhost:5173', 'http://localhost:5173/', '*', 'null']) {
      const res = await app.request('/nonce', { method: 'POST', headers: { Origin: o } });
      expect(cors(res)).toEqual([]);
      const pre = await app.request('/nonce', {
        method: 'OPTIONS',
        headers: { Origin: o, 'Access-Control-Request-Method': 'POST' },
      });
      expect(cors(pre)).toEqual([]);
    }
  });

  it('emits no CORS headers when the list is empty or the request has no Origin', async () => {
    const res = await makeApp([]).request('/nonce', { method: 'POST', headers: { Origin: WALLET } });
    expect(cors(res)).toEqual([]);
    const none = await makeApp([WALLET]).request('/nonce', { method: 'POST' });
    expect(cors(none)).toEqual([]);
  });

  it.each(PAGES)('leaves the sign-in route %s %s without CORS headers', async (method, path) => {
    const res = await makeApp([WALLET]).request(path, { method, headers: { Origin: WALLET } });
    expect(cors(res)).toEqual([]);
  });

  it('keeps 405 for preflight on sign-in routes', async () => {
    const res = await makeApp([WALLET]).request('/', {
      method: 'OPTIONS',
      headers: { Origin: WALLET, 'Access-Control-Request-Method': 'GET' },
    });
    expect(res.status).toBe(405);
  });
});

describe('REGISTRY_ALLOWED_ORIGINS config', () => {
  const env = (value: string | undefined) => ({
    REGISTRY_KEY: JSON.stringify({
      kty: 'EC',
      crv: 'P-256',
      x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU',
      y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0',
      d: 'jpsQnnGQmL-YBIffH1136cspYG6-0iY7X1fCE9-E9LI',
    }),
    GITHUB_CLIENT_ID: 'id',
    GITHUB_CLIENT_SECRET: 'secret',
    PUBLIC_BASE_URL: 'http://localhost:8787',
    REGISTRY_ALLOWED_ORIGINS: value,
  });
  const origins = (value: string | undefined) => {
    const r = loadConfig(env(value));
    return r.ok ? r.value.allowedOrigins : r.error.variable;
  };

  it('defaults to an empty list', () => {
    expect(origins(undefined)).toEqual([]);
    expect(origins('  ')).toEqual([]);
  });
  it('parses comma-separated exact origins and drops duplicates', () => {
    expect(origins('https://w.example.com, http://localhost:5173,http://localhost:5173')).toEqual([
      'https://w.example.com',
      'http://localhost:5173',
    ]);
  });
  it.each(['not a url', 'https://a.example.com/path', 'https://a.example.com/', 'ftp://a.example.com', 'https://a.example.com,,https://b.example.com', 'https://u:p@a.example.com', '*'])(
    'rejects %j naming only the variable',
    (value) => {
      const r = loadConfig(env(value));
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.error).toEqual({ variable: 'REGISTRY_ALLOWED_ORIGINS' });
      }
    },
  );
});
