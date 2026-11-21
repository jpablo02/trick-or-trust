import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import type { Config } from './config.js';

// Feature: guard, Property 12: Every Relay response is no-store
// **Validates: Requirements 2.6, 4.8, 6.8**

const NOW = 1_000_000;

function makeApp() {
  let counter = 0;
  const config: Config = {
    port: 1,
    allowedOrigins: ['https://wallet.example'],
    // Low limits so 429 and store-full responses are reachable.
    rateLimitPerMinute: 6,
    maxChallenges: 2,
    maxPolls: 200,
  };
  return createApp({
    config,
    clock: () => NOW,
    random: (n) => {
      counter += 1;
      const out = new Uint8Array(n);
      new DataView(out.buffer).setUint32(0, counter);
      return out;
    },
    clientAddress: () => '127.0.0.1',
  });
}

const validChallenge = { nonce: 'n-1', audience: 'did:jwk:agent', purpose: 'run: ls', expiresAt: NOW + 60_000 };

const id = fc.oneof(
  fc.constant('abc'),
  fc.string({ maxLength: 20 }).map((s) => encodeURIComponent(s)),
  fc.stringMatching(/^[A-Za-z0-9_-]{22,43}$/),
);

// Poll routes are limited to unknown ids so a request never holds for the long-poll window.
const path = fc.oneof(
  fc.constant('/v1/challenges'),
  id.map((i) => `/v1/challenges/${i}`),
  id.map((i) => `/v1/challenges/${i}/response`),
  fc.constant('/v1/bindings'),
  id.map((i) => `/v1/bindings/${i}/credential`),
  fc.string({ maxLength: 20 }).map((s) => `/${encodeURIComponent(s)}`),
);

const body = fc.oneof(
  fc.constant(undefined),
  fc.constant('not json'),
  fc.constant(JSON.stringify({ challenge: validChallenge })),
  fc.constant(JSON.stringify({ jws: 'a.b.c' })),
  fc.constant(JSON.stringify({ credential: 'x' })),
  fc.json(),
  fc.constant('x'.repeat(100_000)),
);

const request = fc.record({
  method: fc.constantFrom('GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'),
  path,
  body,
  origin: fc.constantFrom(undefined, 'https://wallet.example', 'https://evil.example'),
  pairing: fc.constantFrom(undefined, 'wrong', 'A'.repeat(43)),
});

describe('Property 12: every Relay response is no-store', () => {
  it('carries Cache-Control: no-store on every route and status', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(request, { minLength: 1, maxLength: 10 }), async (reqs) => {
        const app = makeApp();
        // Seed so some requests hit live entries and success statuses.
        const seed = await app.request('/v1/challenges', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ challenge: validChallenge }),
        });
        expect(seed.headers.get('cache-control')).toBe('no-store');

        for (const r of reqs) {
          const headers: Record<string, string> = { 'content-type': 'application/json' };
          if (r.origin !== undefined) headers['Origin'] = r.origin;
          if (r.pairing !== undefined) headers['X-Pairing-Code'] = r.pairing;
          const payload = r.method === 'GET' || r.method === 'OPTIONS' ? undefined : r.body;
          const res = await app.request(r.path, {
            method: r.method,
            headers,
            ...(payload !== undefined ? { body: payload } : {}),
          });
          expect(res.headers.get('cache-control')).toBe('no-store');
        }
      }),
      { numRuns: 100 },
    );
  });

  it('covers 201, 400, 404, 429 and 413-class statuses (sanity)', async () => {
    const app = makeApp();
    const statuses = new Set<number>();
    const json = { 'content-type': 'application/json' };
    const calls: Array<[string, RequestInit]> = [
      ['/v1/challenges', { method: 'POST', headers: json, body: JSON.stringify({ challenge: validChallenge }) }],
      ['/v1/challenges', { method: 'POST', headers: json, body: 'not json' }],
      ['/v1/challenges/abc', { method: 'GET' }],
      ['/v1/challenges', { method: 'POST', headers: json, body: 'x'.repeat(100_000) }],
    ];
    // Exhaust the per-minute limit so a 429 is reached.
    for (let i = 0; i < 6; i++) calls.push(['/v1/challenges/abc', { method: 'GET' }]);
    for (const [p, init] of calls) {
      const res = await app.request(p, init);
      statuses.add(res.status);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
    for (const s of [201, 400, 404, 413, 429]) expect(statuses.has(s)).toBe(true);
  });
});
