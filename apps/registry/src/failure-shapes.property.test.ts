import fc from 'fast-check';
import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, it } from 'vitest';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import type { Deps } from './deps.js';
import type { GitHubClient } from './github.js';
import { InMemoryStore } from './memory-store.js';
import { createRateLimiter } from './rate-limit.js';
import type { IssuanceStore } from './store.js';
import { buildProof, createTestWallet } from './test-wallet.js';
import type { TestWallet } from './test-wallet.js';

// Feature: registry, Property 19: Every failure is a JSON error with no credential
// **Validates: Requirements 6.7, 6.8, 6.10, 9.1, 9.2, 9.3, 9.4, 9.5, 12.9**

const BASE = 'https://registry.example';
const NOW = 1_700_000_000_000;
let config: Config;
let wallet: TestWallet;

beforeAll(async () => {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  const loaded = loadConfig({
    REGISTRY_KEY: JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }),
    GITHUB_CLIENT_ID: 'id',
    GITHUB_CLIENT_SECRET: 'secret',
    PUBLIC_BASE_URL: BASE,
  });
  if (!loaded.ok) throw new Error('config failed');
  config = loaded.value;
  wallet = await createTestWallet();
});

// GitHub client that always fails; the JSON endpoints must not depend on it.
const failingGithub: GitHubClient = {
  authorizeUrl: () => {
    throw new Error('github down');
  },
  fetchProfile: () => Promise.reject(new Error('github down')),
};

function failingStore(message: string): IssuanceStore {
  const fail = (): Promise<never> => Promise.reject(new Error(message));
  return {
    putSession: fail,
    getSession: fail,
    putOAuthState: fail,
    consumeOAuthState: fail,
    putPreAuthCode: fail,
    consumePreAuthCode: fail,
    putAccessGrant: fail,
    getAccessGrant: fail,
    consumeAccessGrant: fail,
    putNonce: fail,
    consumeNonce: fail,
  };
}

function makeRandom(): (n: number) => Uint8Array {
  let counter = 0;
  return (n) => {
    counter += 1;
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = (counter * 31 + i * 7) & 0xff;
    out[0] = counter & 0xff;
    out[1] = (counter >> 8) & 0xff;
    return out;
  };
}

function makeApp(opts: { store?: IssuanceStore; limit?: number }) {
  const clock = () => NOW;
  const store = opts.store ?? new InMemoryStore(clock, { maxEntries: 5000, maxNonces: 5000 });
  const deps: Deps = {
    config,
    clock,
    random: makeRandom(),
    store,
    github: failingGithub,
    rateLimiter: createRateLimiter(clock, { limit: opts.limit ?? 1_000_000, windowMs: 60_000, maxClients: 100 }),
    clientAddress: () => '203.0.113.7',
  };
  return { app: createApp(deps, { log: () => undefined }), store };
}

interface Outcome {
  res: Response;
  text: string;
  /** Required status check for this scenario. */
  statusOk: (s: number) => boolean;
}

const JSON_ROUTES = ['/token', '/nonce', '/credential'] as const;
const GET_ONLY = ['/.well-known/openid-credential-issuer', '/.well-known/oauth-authorization-server', '/registry-key'];
const post = (path: string, init: RequestInit = {}): RequestInit & { path: string } => ({ method: 'POST', path, ...init });

async function run(app: { request: (i: string, init?: RequestInit) => Response | Promise<Response> }, req: RequestInit & { path: string }, statusOk: (s: number) => boolean): Promise<Outcome> {
  const { path, ...init } = req;
  const res = await app.request(path, init);
  return { res, text: await res.text(), statusOk };
}

const is4xx5xx = (s: number): boolean => s >= 400 && s <= 599;

type Scenario = (seed: { text: string; n: number; method: string; msg: string }) => Promise<Outcome>;

const scenarios: Scenario[] = [
  // wrong method on a POST-only route (including /nonce)
  async ({ n, method }) => {
    const { app } = makeApp({});
    const m = ['GET', 'PUT', 'DELETE', 'PATCH'][n % 4] ?? 'GET';
    void method;
    return run(app, { path: JSON_ROUTES[n % 3] as string, method: m }, (s) => s === 405);
  },
  // wrong method on a GET-only route
  async ({ n }) => {
    const { app } = makeApp({});
    const m = ['POST', 'PUT', 'DELETE', 'PATCH'][n % 4] ?? 'POST';
    return run(app, { path: GET_ONLY[n % 3] as string, method: m }, (s) => s === 405);
  },
  // unknown path
  async ({ text, n }) => {
    const { app } = makeApp({});
    const path = `/zz-${text.replace(/[^a-z0-9]/gi, '')}${n}`;
    return run(app, { path, method: n % 2 === 0 ? 'GET' : 'POST' }, (s) => s === 404);
  },
  // oversized body
  async ({ n }) => {
    const { app } = makeApp({});
    const body = 'a'.repeat(16 * 1024 + 1 + (n % 2000));
    return run(app, post(JSON_ROUTES[n % 3] as string, { body, headers: { 'content-type': 'application/json' } }), (s) => s === 413);
  },
  // rate-limited nonce request
  async () => {
    const { app } = makeApp({ limit: 1 });
    await app.request('/nonce', { method: 'POST' });
    return run(app, post('/nonce'), (s) => s === 429);
  },
  // invalid input on token
  async ({ text, n }) => {
    const { app } = makeApp({});
    const bodies = [text, '', 'grant_type=wrong', `pre-authorized_code=${encodeURIComponent(text)}`, '{"x":'];
    return run(
      app,
      post('/token', { body: bodies[n % bodies.length] as string, headers: { 'content-type': 'application/x-www-form-urlencoded' } }),
      is4xx5xx,
    );
  },
  // invalid input on credential (no bearer, garbage body, unknown token)
  async ({ text, n }) => {
    const { app } = makeApp({});
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (n % 2 === 0) headers['authorization'] = `Bearer ${text.replace(/\s/g, '') || 'x'}`;
    return run(app, post('/credential', { headers, body: n % 3 === 0 ? text : JSON.stringify({ credential_configuration_id: text }) }), is4xx5xx);
  },
  // failing store on every JSON route
  async ({ n, msg, text }) => {
    const { app } = makeApp({ store: failingStore(`boom-${msg}`) });
    const path = JSON_ROUTES[n % 3] as string;
    const proof = await buildProof(wallet, { audience: BASE, now: NOW, nonce: text || 'n' });
    const init =
      path === '/token'
        ? post(path, {
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Apre-authorized_code&pre-authorized_code=abc',
          })
        : path === '/credential'
          ? post(path, {
              headers: { 'content-type': 'application/json', authorization: 'Bearer tok' },
              body: JSON.stringify({ credential_configuration_id: 'PersonCredential', proof: { proof_type: 'jwt', jwt: proof } }),
            })
          : post(path);
    return run(app, init, (s) => s >= 500 && s <= 599);
  },
  // failing Seal: a stored grant whose name the Seal rejects (too long)
  async ({ text }) => {
    const { app, store } = makeApp({});
    await store.putAccessGrant({ token: 'tok-seal', name: 'x'.repeat(300) + text, expiresAt: NOW + 300_000 });
    await store.putNonce({ nonce: 'nonce-seal', expiresAt: NOW + 300_000 });
    const proof = await buildProof(wallet, { audience: BASE, now: NOW, nonce: 'nonce-seal' });
    return run(
      app,
      post('/credential', {
        headers: { 'content-type': 'application/json', authorization: 'Bearer tok-seal' },
        body: JSON.stringify({ credential_configuration_id: 'PersonCredential', proof: { proof_type: 'jwt', jwt: proof } }),
      }),
      is4xx5xx,
    );
  },
];

describe('Property 19: Every failure is a JSON error with no credential', () => {
  it('returns a JSON error body, no credential and no stack trace for every failing request', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: scenarios.length - 1 }),
        fc.record({
          text: fc.string({ maxLength: 40 }),
          n: fc.nat({ max: 10_000 }),
          method: fc.constantFrom('GET', 'PUT', 'DELETE', 'PATCH'),
          msg: fc.stringMatching(/^[a-z0-9]{8,16}$/),
        }),
        async (index, seed) => {
          const scenario = scenarios[index] as Scenario;
          const { res, text, statusOk } = await scenario(seed);
          if (!statusOk(res.status)) return false;
          if (!(res.headers.get('content-type') ?? '').includes('application/json')) return false;
          let body: unknown;
          try {
            body = JSON.parse(text);
          } catch {
            return false;
          }
          if (typeof body !== 'object' || body === null || Array.isArray(body)) return false;
          const rec = body as Record<string, unknown>;
          if (typeof rec['error'] !== 'string' || typeof rec['error_description'] !== 'string') return false;
          if ('credential' in rec || 'credentials' in rec) return false;
          if (/\n\s+at |Error:|boom-|github down/.test(text)) return false;
          return true;
        },
      ),
      { numRuns: 200 },
    );
  });
});
