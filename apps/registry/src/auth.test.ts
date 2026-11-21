import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { PRE_AUTH_TTL_MS, STATE_TTL_MS } from './constants.js';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import type { Deps } from './deps.js';
import { createGitHubClient, GitHubError } from './github.js';
import type { GitHubClient } from './github.js';
import { InMemoryStore } from './memory-store.js';
import { parseOfferLink } from './offer.js';
import { createRateLimiter } from './rate-limit.js';
import type { IssuanceStore } from './store.js';

const BASE = 'https://registry.example';
let config: Config;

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
});

interface Setup {
  app: ReturnType<typeof createApp>;
  store: IssuanceStore;
  stored: string[];
  setNow: (n: number) => void;
}

function setup(github: GitHubClient, cfg?: Config): Setup {
  let now = 1_000_000;
  const clock = () => now;
  let counter = 0;
  const inner = new InMemoryStore(clock, { maxEntries: 20, maxNonces: 10 });
  const stored: string[] = [];
  // Records everything written to the store so tests can scan it.
  const store = new Proxy(inner, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver) as unknown;
      if (typeof v !== 'function') return v;
      return (...args: unknown[]) => {
        if (String(prop).startsWith('put')) stored.push(`${String(prop)}:${JSON.stringify(args)}`);
        return (v as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  }) as IssuanceStore;
  const deps: Deps = {
    config: cfg ?? config,
    clock,
    random: (n) => {
      counter += 1;
      return new Uint8Array(n).fill(counter);
    },
    store,
    github,
    rateLimiter: createRateLimiter(clock, { limit: 5, windowMs: 60_000, maxClients: 10 }),
    clientAddress: () => '203.0.113.1',
  };
  return { app: createApp(deps, { log: () => {} }), store, stored, setNow: (n) => (now = n) };
}

const okGithub: GitHubClient = {
  authorizeUrl: (state, redirectUri) =>
    `https://github.example/authorize?state=${encodeURIComponent(state)}&r=${encodeURIComponent(redirectUri)}`,
  fetchProfile: () => Promise.resolve({ login: 'octo', name: 'Octo Cat' }),
};

async function startSignIn(s: Setup) {
  const res = await s.app.request('/auth/github');
  const location = res.headers.get('location') ?? '';
  const state = new URL(location).searchParams.get('state') ?? '';
  const setCookie = res.headers.get('set-cookie') ?? '';
  const cookie = setCookie.split(';')[0] ?? '';
  return { res, location, state, setCookie, cookie };
}

describe('GET /auth/github', () => {
  it('redirects to GitHub with a state and sets a hardened session cookie', async () => {
    const s = setup(okGithub);
    const { res, location, state, setCookie } = await startSignIn(s);
    expect(res.status).toBe(302);
    expect(location.startsWith('https://github.example/authorize?')).toBe(true);
    expect(state).not.toBe('');
    expect(new URL(location).searchParams.get('r')).toBe(`${BASE}/auth/github/callback`);
    expect(setCookie).toMatch(/^tot_sid=[^;]+/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Path=\//i);
    expect(setCookie).toMatch(/;\s*Secure/i);
  });

  it('omits Secure when secure cookies are off', async () => {
    const s = setup(okGithub, { ...config, secureCookies: false });
    const { setCookie } = await startSignIn(s);
    expect(setCookie).not.toMatch(/Secure/i);
    expect(setCookie).toMatch(/HttpOnly/i);
  });

  it('issues a fresh state for every sign-in', async () => {
    const s = setup(okGithub);
    const a = await startSignIn(s);
    const b = await startSignIn(s);
    expect(a.state).not.toBe(b.state);
  });
});

describe('GET /auth/github/callback errors', () => {
  const failing: Array<[string, GitHubClient]> = [
    ['GitHub rejects the exchange', { ...okGithub, fetchProfile: () => Promise.reject(new GitHubError('denied')) }],
    ['GitHub is unreachable', { ...okGithub, fetchProfile: () => Promise.reject(new TypeError('fetch failed')) }],
  ];

  for (const [label, github] of failing) {
    it(`creates no offer when ${label}`, async () => {
      const s = setup(github);
      const { state, cookie } = await startSignIn(s);
      s.stored.length = 0;
      const res = await s.app.request(`/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`, {
        headers: { cookie },
      });
      expect(res.status).toBe(502);
      expect(res.headers.get('x-error-code')).toBe('access_denied');
      expect(res.headers.get('content-type')).toContain('text/html');
      expect(await res.text()).not.toContain('openid-credential-offer');
      expect(s.stored.some((e) => e.startsWith('putPreAuthCode'))).toBe(false);
    });
  }

  it('creates no offer when GitHub redirects back with an error', async () => {
    const s = setup(okGithub);
    const { state, cookie } = await startSignIn(s);
    s.stored.length = 0;
    const res = await s.app.request(
      `/auth/github/callback?error=access_denied&state=${encodeURIComponent(state)}`,
      { headers: { cookie } },
    );
    expect(res.status).toBe(502);
    expect(s.stored.some((e) => e.startsWith('putPreAuthCode'))).toBe(false);
  });

  it('rejects a callback without the session cookie', async () => {
    const s = setup(okGithub);
    const { state } = await startSignIn(s);
    const res = await s.app.request(`/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`);
    expect(res.status).toBe(400);
    expect(res.headers.get('x-error-code')).toBe('invalid_state');
  });

  it('rejects an expired state', async () => {
    const s = setup(okGithub);
    const { state, cookie } = await startSignIn(s);
    s.setNow(1_000_000 + STATE_TTL_MS);
    const res = await s.app.request(`/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`, {
      headers: { cookie },
    });
    expect(res.status).toBe(400);
    expect(res.headers.get('x-error-code')).toBe('invalid_state');
  });
});

describe('GitHub token handling', () => {
  it('does not retain the GitHub access token anywhere', async () => {
    const TOKEN = 'gho_SUPER_SECRET_TOKEN';
    const calls: string[] = [];
    const fakeFetch = ((url: string) => {
      calls.push(url);
      const body = url.includes('access_token')
        ? { access_token: TOKEN }
        : { login: 'octo', name: 'Octo Cat' };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    }) as unknown as typeof fetch;
    const github = createGitHubClient({ clientId: 'id', clientSecret: 'secret', fetch: fakeFetch });
    const s = setup(github);
    const { state, cookie } = await startSignIn(s);
    const res = await s.app.request(`/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`, {
      headers: { cookie },
    });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(2);
    const text = await res.text();
    const headers = JSON.stringify([...res.headers.entries()]);
    expect(text).not.toContain(TOKEN);
    expect(headers).not.toContain(TOKEN);
    expect(s.stored.join('\n')).not.toContain(TOKEN);
    expect(text).toContain('Octo Cat');
  });
});

describe('offer page', () => {
  async function signedIn(s: Setup) {
    const { state, cookie } = await startSignIn(s);
    const res = await s.app.request(`/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`, {
      headers: { cookie },
    });
    return { res, cookie, html: await res.clone().text() };
  }

  it('shows the offer link, QR SVG, remaining time and is not cacheable', async () => {
    const s = setup(okGithub);
    const { res, html } = await signedIn(s);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(html).toContain('Octo Cat');
    expect(html).toContain('<svg');
    expect(html).not.toContain('<script');
    const mins = Math.floor(PRE_AUTH_TTL_MS / 60_000);
    expect(html).toContain(`This offer ends in ${mins} min 0 s.`);

    const href = /<a href="(openid-credential-offer:[^"]+)"/.exec(html)?.[1];
    expect(href).toBeDefined();
    const link = href!.replace(/&amp;/g, '&');
    const parsed = parseOfferLink(link);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.value.credential_issuer).toBe(BASE);
  });

  it('shows the time left when the page is refreshed later', async () => {
    const s = setup(okGithub);
    const { cookie } = await signedIn(s);
    s.setNow(1_000_000 + 90_000);
    const res = await s.app.request('/offer/refresh', { method: 'POST', headers: { cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const mins = Math.floor(PRE_AUTH_TTL_MS / 60_000);
    expect(await res.text()).toContain(`This offer ends in ${mins} min 0 s.`);
  });

  it('refuses to refresh without a signed-in session', async () => {
    const s = setup(okGithub);
    const res = await s.app.request('/offer/refresh', { method: 'POST' });
    expect(res.status).toBe(400);
    expect(res.headers.get('x-error-code')).toBe('invalid_state');
  });
});
