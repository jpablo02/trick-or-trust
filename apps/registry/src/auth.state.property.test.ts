import { exportJWK, generateKeyPair } from 'jose';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import { STATE_TTL_MS } from './constants.js';
import type { Deps } from './deps.js';
import type { GitHubClient } from './github.js';
import { InMemoryStore } from './memory-store.js';
import { createRateLimiter } from './rate-limit.js';
import type { PreAuthCode } from './store.js';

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

type CookieKind = 'own' | 'other' | 'none';
interface Attempt {
  cookie: CookieKind;
  advanceMs: number;
}

function setup() {
  let now = 1_000_000;
  const clock = () => now;
  let counter = 0;
  const random = (n: number) => {
    const out = new Uint8Array(n);
    new DataView(out.buffer).setUint32(0, ++counter);
    return out;
  };
  const inner = new InMemoryStore(clock, { maxEntries: 100, maxNonces: 100 });
  const codes: PreAuthCode[] = [];
  const store = Object.create(inner) as InMemoryStore;
  store.putPreAuthCode = async (c: PreAuthCode) => {
    codes.push(c);
    return inner.putPreAuthCode(c);
  };
  let profileCalls = 0;
  const github: GitHubClient = {
    authorizeUrl: (state) => `https://github.example/authorize?state=${state}`,
    fetchProfile: async () => {
      profileCalls++;
      return { login: 'octo', name: null };
    },
  };
  const deps: Deps = {
    config,
    clock,
    random,
    store,
    github,
    rateLimiter: createRateLimiter(clock, { limit: 5, windowMs: 60_000, maxClients: 10 }),
    clientAddress: () => '203.0.113.1',
  };
  const app = createApp(deps, { log: () => {} });
  return {
    app,
    codes,
    advance: (ms: number) => {
      now += ms;
    },
    profileCalls: () => profileCalls,
  };
}

async function startSignIn(app: ReturnType<typeof setup>['app']) {
  const res = await app.request('/auth/github');
  const state = new URL(res.headers.get('location')!).searchParams.get('state')!;
  const cookie = /tot_sid=([^;]+)/.exec(res.headers.get('set-cookie')!)![1]!;
  return { state, cookie };
}

const attemptArb: fc.Arbitrary<Attempt> = fc.record({
  cookie: fc.constantFrom<CookieKind>('own', 'other', 'none'),
  advanceMs: fc.oneof(
    fc.integer({ min: 0, max: 2 * STATE_TTL_MS }),
    fc.constantFrom(0, STATE_TTL_MS - 1, STATE_TTL_MS, STATE_TTL_MS + 1),
  ),
});

describe('Property 3: OAuth state is single-use, session-bound and time-limited', () => {
  it('Feature: registry, Property 3: OAuth state is single-use, session-bound and time-limited', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(attemptArb, { minLength: 1, maxLength: 5 }), async (attempts) => {
        const t = setup();
        const own = await startSignIn(t.app);
        const other = await startSignIn(t.app);
        let elapsed = 0;
        let consumed = false;

        for (const a of attempts) {
          t.advance(a.advanceMs);
          elapsed += a.advanceMs;
          const cookie = a.cookie === 'own' ? own.cookie : a.cookie === 'other' ? other.cookie : undefined;
          const headers: Record<string, string> = {};
          if (cookie !== undefined) headers.cookie = `tot_sid=${cookie}`;
          const codesBefore = t.codes.length;
          const callsBefore = t.profileCalls();

          const res = await t.app.request(`/auth/github/callback?code=abc&state=${own.state}`, { headers });

          const shouldSucceed = a.cookie === 'own' && !consumed && elapsed < STATE_TTL_MS;
          if (shouldSucceed) {
            expect(res.status).toBe(200);
            expect(t.codes.length).toBe(codesBefore + 1);
            consumed = true;
          } else {
            expect(res.status).toBe(400);
            expect(res.headers.get('x-error-code')).toBe('invalid_state');
            expect(t.codes.length).toBe(codesBefore);
            expect(t.profileCalls()).toBe(callsBefore);
          }
        }
        expect(t.codes.length).toBe(consumed ? 1 : 0);
      }),
      { numRuns: 100 },
    );
  });
});
