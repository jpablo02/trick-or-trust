import * as fc from 'fast-check';
import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import { NONCE_TTL_MS } from './constants.js';
import type { Deps } from './deps.js';
import { GitHubError } from './github.js';
import type { GitHubClient } from './github.js';
import { InMemoryStore } from './memory-store.js';
import { createRateLimiter } from './rate-limit.js';

// Feature: registry, Property 15: Nonce endpoint responses are fresh, unauthenticated and uncacheable
// **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.6, 12.6**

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

const github: GitHubClient = {
  authorizeUrl: (state, redirectUri) => `https://github.example/authorize?state=${state}&r=${redirectUri}`,
  fetchProfile: () => Promise.reject(new GitHubError('stub')),
};

/** Deterministic counter-based random: 16 distinct bytes per call, never repeating. */
function counterRandom() {
  let n = 0;
  return (bytes: number): Uint8Array => {
    n += 1;
    const out = new Uint8Array(bytes);
    let v = n;
    for (let i = bytes - 1; i >= 0 && v > 0; i--) {
      out[i] = v & 0xff;
      v = Math.floor(v / 256);
    }
    return out;
  };
}

interface Req {
  bodyLength: number;
  bodyChar: string;
  contentType: string | undefined;
  authorization: string | undefined;
}

const reqArb: fc.Arbitrary<Req> = fc.record({
  bodyLength: fc.oneof(fc.constant(0), fc.constant(16 * 1024), fc.integer({ min: 0, max: 16 * 1024 })),
  bodyChar: fc.constantFrom('x', '{', 'a', '='),
  contentType: fc.constantFrom(undefined, 'application/json', 'text/plain', 'application/x-www-form-urlencoded'),
  authorization: fc.oneof(
    fc.constant(undefined),
    fc.stringMatching(/^[A-Za-z0-9._~+/-]{1,40}$/).map((t) => `Bearer ${t}`),
    fc.constant('Bearer '),
    fc.constant('Basic Zm9vOmJhcg=='),
  ),
});

describe('Property 15: Nonce endpoint responses are fresh, unauthenticated and uncacheable', () => {
  it('returns fresh, no-store nonces accepted by the store exactly once before expiry', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(reqArb, { minLength: 1, maxLength: 12 }), async (reqs) => {
        let now = 1_000_000;
        const clock = () => now;
        const store = new InMemoryStore(clock, { maxEntries: 100, maxNonces: 100 });
        const deps: Deps = {
          config,
          clock,
          random: counterRandom(),
          store,
          github,
          rateLimiter: createRateLimiter(clock, { limit: 1000, windowMs: 60_000, maxClients: 10 }),
          clientAddress: () => '203.0.113.1',
        };
        const app = createApp(deps, { log: () => {} });

        const seen = new Set<string>();
        const issued: string[] = [];
        for (const r of reqs) {
          const headers: Record<string, string> = {};
          if (r.contentType !== undefined) headers['content-type'] = r.contentType;
          if (r.authorization !== undefined) headers['authorization'] = r.authorization;
          const res = await app.request('/nonce', {
            method: 'POST',
            headers,
            body: r.bodyChar.repeat(r.bodyLength),
          });
          expect(res.status).toBe(200);
          expect(res.headers.get('cache-control')).toBe('no-store');
          const body = (await res.json()) as { c_nonce?: unknown };
          expect(typeof body.c_nonce).toBe('string');
          const nonce = body.c_nonce as string;
          // 128 bits of base64url is at least 22 characters.
          expect(nonce).toMatch(/^[A-Za-z0-9_-]{22,}$/);
          expect(Buffer.from(nonce, 'base64url').length).toBeGreaterThanOrEqual(16);
          expect(seen.has(nonce)).toBe(false);
          seen.add(nonce);
          issued.push(nonce);
          now += 1000;
        }

        // Still before the 5 minute expiry of every nonce: accepted exactly once.
        const first = issued[0] as string;
        const firstExpiry = 1_000_000 + NONCE_TTL_MS;
        expect(now).toBeLessThan(firstExpiry);
        for (const nonce of issued) {
          expect(await store.consumeNonce(nonce)).toBe(true);
          expect(await store.consumeNonce(nonce)).toBe(false);
        }
        expect(await store.consumeNonce('never-issued')).toBe(false);

        // Nonces are rejected once their 5 minute lifetime has elapsed.
        const res = await app.request('/nonce', { method: 'POST' });
        const late = ((await res.json()) as { c_nonce: string }).c_nonce;
        now += NONCE_TTL_MS;
        expect(await store.consumeNonce(late)).toBe(false);
        expect(first).toBeDefined();
      }),
      { numRuns: 100 },
    );
  });
});
