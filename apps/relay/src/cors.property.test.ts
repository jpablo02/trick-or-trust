import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import type { Config } from './config.js';

// Feature: guard, Property 9: CORS headers appear only for exact allow-list matches
// **Validates: Requirements 5.8, 5.9**

const scheme = fc.constantFrom('http', 'https');
const host = fc.constantFrom('example.com', 'wallet.example.org', 'localhost', 'a.b.test', '127.0.0.1');
const port = fc.option(fc.integer({ min: 1, max: 65_535 }), { nil: undefined });
const origin = fc
  .tuple(scheme, host, port)
  .map(([s, h, p]) => `${s}://${h}${p === undefined ? '' : `:${p}`}`);

/** Near misses of an origin: case, trailing slash or path, whitespace, scheme, port, subdomain. */
const mutate = (o: string): fc.Arbitrary<string> =>
  fc.constantFrom(
    o.toUpperCase(),
    `${o}/`,
    `${o}/path`,
    ` ${o}`,
    `${o} `,
    o.startsWith('https') ? o.replace('https', 'http') : o.replace('http', 'https'),
    `${o}:1`,
    o.replace('://', '://sub.'),
    `${o}.evil.test`,
    o.replace('://', '://x@'),
    'null',
    '*',
  );

const allowList = fc.array(origin, { maxLength: 5 });

const requestOrigin = (list: string[]): fc.Arbitrary<string> =>
  fc.oneof(
    origin,
    fc.string({ maxLength: 40 }).filter((s) => /^[\x20-\x7e]*$/.test(s)),
    ...(list.length > 0 ? [fc.constantFrom(...list), fc.constantFrom(...list).chain(mutate)] : []),
  );

const makeApp = (allowedOrigins: string[]) => {
  const config: Config = { port: 1, allowedOrigins, rateLimitPerMinute: 10_000, maxChallenges: 1, maxPolls: 10 };
  return createApp({
    config,
    clock: () => 1_000_000,
    random: (n) => new Uint8Array(n),
    clientAddress: () => '127.0.0.1',
  });
};

/** Header values are trimmed by the Fetch Headers API, so the Relay sees the trimmed Origin. */
const received = (o: string): string => new Headers({ Origin: o }).get('Origin') ?? '';

const corsHeaders = (res: Response): string[] =>
  [...res.headers.keys()].filter((k) => k.toLowerCase().startsWith('access-control-'));

const scenario = fc.array(origin, { maxLength: 5 }).chain((list) =>
  fc.record({ list: fc.constant(list), o: requestOrigin(list) }),
);

describe('Property 9: CORS headers appear only for exact allow-list matches', () => {
  it('emits CORS allow headers on simple requests iff the Origin equals a list entry', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, fc.constantFrom('GET', 'POST'), async ({ list, o }, method) => {
        const app = makeApp(list);
        const res = await app.request('/v1/challenges/unknown', { method, headers: { Origin: o } });
        if (list.includes(received(o))) {
          expect(res.headers.get('access-control-allow-origin')).toBe(received(o));
        } else {
          expect(corsHeaders(res)).toEqual([]);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('answers preflight with CORS headers iff the Origin equals a list entry', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async ({ list, o }) => {
        const app = makeApp(list);
        const res = await app.request('/v1/challenges', {
          method: 'OPTIONS',
          headers: { Origin: o, 'Access-Control-Request-Method': 'POST' },
        });
        if (list.includes(received(o))) {
          expect(res.headers.get('access-control-allow-origin')).toBe(received(o));
          expect(res.headers.get('access-control-allow-methods')).toContain('POST');
        } else {
          expect(corsHeaders(res)).toEqual([]);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('never emits CORS headers without an Origin header, or with an empty allow-list', async () => {
    await fc.assert(
      fc.asyncProperty(allowList, origin, async (list, o) => {
        const noOrigin = await makeApp(list).request('/v1/challenges/unknown');
        expect(corsHeaders(noOrigin)).toEqual([]);
        const emptyList = await makeApp([]).request('/v1/challenges/unknown', { headers: { Origin: o } });
        expect(corsHeaders(emptyList)).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });
});
