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

// Feature: registry, Property 16: Nonce endpoint limits fail closed (handler part)
// **Validates: Requirements 6.8, 6.9, 12.6**

const BASE = 'https://registry.example';
const WINDOW_MS = 60_000;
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

const github: GitHubClient = {
  authorizeUrl: () => 'https://github.example/authorize',
  fetchProfile: () => Promise.resolve({ login: 'octo', name: 'Octo Cat' }),
};

interface Harness {
  post: (addr: string) => Promise<{ status: number; body: Record<string, unknown>; retryAfter: string | null }>;
  advance: (ms: number) => void;
}

function makeHarness(limit: number, maxNonces: number, wrap?: (s: IssuanceStore) => IssuanceStore): Harness {
  let now = 1_000_000;
  const clock = () => now;
  let counter = 0;
  const random = (n: number): Uint8Array => {
    counter += 1;
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = (counter * 31 + i * 7) & 0xff;
    out[0] = counter & 0xff;
    out[1] = (counter >> 8) & 0xff;
    out[2] = (counter >> 16) & 0xff;
    return out;
  };
  const base = new InMemoryStore(clock, { maxEntries: 5000, maxNonces });
  const deps: Deps = {
    config,
    clock,
    random,
    store: wrap ? wrap(base) : base,
    github,
    rateLimiter: createRateLimiter(clock, { limit, windowMs: WINDOW_MS, maxClients: 1000 }),
    clientAddress: (c) => c.req.header('x-test-addr') ?? 'unknown',
  };
  const app = createApp(deps, { log: () => undefined });
  return {
    post: async (addr) => {
      const res = await app.request('/nonce', { method: 'POST', headers: { 'x-test-addr': addr } });
      const body = (await res.json()) as Record<string, unknown>;
      return { status: res.status, body, retryAfter: res.headers.get('Retry-After') };
    },
    advance: (ms) => {
      now += ms;
    },
  };
}

const addrArb = fc.ipV4();

describe('Property 16: Nonce endpoint limits fail closed (handler part)', () => {
  it('allows at most L per address, answers 429 without c_nonce, spares other addresses and recovers after the window', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 1, max: 6 }),
        fc.tuple(addrArb, addrArb).filter(([a, b]) => a !== b),
        async (limit, extra, [addrA, addrB]) => {
          const h = makeHarness(limit, 10_000);
          for (let i = 0; i < limit + extra; i++) {
            const r = await h.post(addrA);
            if (i < limit) {
              if (r.status !== 200 || typeof r.body.c_nonce !== 'string') return false;
            } else {
              if (r.status !== 429 || r.body.error !== 'too_many_requests') return false;
              if (r.retryAfter === null || 'c_nonce' in r.body) return false;
            }
          }
          const other = await h.post(addrB);
          if (other.status !== 200 || typeof other.body.c_nonce !== 'string') return false;
          h.advance(WINDOW_MS);
          const again = await h.post(addrA);
          return again.status === 200 && typeof again.body.c_nonce === 'string';
        },
      ),
      { numRuns: 100 },
    );
  });

  it('answers 503 temporarily_unavailable without c_nonce once the nonce maximum is reached', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 8 }), fc.integer({ min: 1, max: 4 }), async (max, extra) => {
        const h = makeHarness(1_000_000, max);
        for (let i = 0; i < max; i++) {
          const r = await h.post('203.0.113.1');
          if (r.status !== 200 || typeof r.body.c_nonce !== 'string') return false;
        }
        for (let i = 0; i < extra; i++) {
          const r = await h.post('203.0.113.1');
          if (r.status !== 503 || r.body.error !== 'temporarily_unavailable' || 'c_nonce' in r.body) return false;
        }
        return true;
      }),
      { numRuns: 100 },
    );
  });

  it('answers 503 temporarily_unavailable without c_nonce when the store write fails', async () => {
    await fc.assert(
      fc.asyncProperty(addrArb, fc.string(), async (addr, message) => {
        const h = makeHarness(1_000_000, 10, (s) => ({
          ...s,
          putNonce: () => Promise.reject(new Error(message)),
        }) as IssuanceStore);
        const r = await h.post(addr);
        return r.status === 503 && r.body.error === 'temporarily_unavailable' && !('c_nonce' in r.body);
      }),
      { numRuns: 100 },
    );
  });
});
