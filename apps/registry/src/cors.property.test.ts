import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { makeCorsAppFactory } from './cors.fixture.js';

// Feature: registry-cors, Property: CORS headers appear only for exact allow-list matches on Wallet routes

const scheme = fc.constantFrom('http', 'https');
const host = fc.constantFrom('example.com', 'wallet.example.org', 'localhost', 'a.b.test', '127.0.0.1');
const port = fc.option(fc.integer({ min: 1, max: 65_535 }), { nil: undefined });
const origin = fc.tuple(scheme, host, port).map(([s, h, p]) => `${s}://${h}${p === undefined ? '' : `:${p}`}`);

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

const requestOrigin = (list: string[]): fc.Arbitrary<string> =>
  fc.oneof(
    origin,
    fc.string({ maxLength: 40 }).filter((s) => /^[\x20-\x7e]*$/.test(s)),
    ...(list.length > 0 ? [fc.constantFrom(...list), fc.constantFrom(...list).chain(mutate)] : []),
  );

/** The Fetch Headers API trims header values, so the Registry sees the trimmed Origin. */
const received = (o: string): string => new Headers({ Origin: o }).get('Origin') ?? '';
const corsHeaders = (res: Response): string[] => [...res.headers.keys()].filter((k) => k.startsWith('access-control-'));

const scenario = fc
  .array(origin, { maxLength: 5 })
  .chain((list) => fc.record({ list: fc.constant(list), o: requestOrigin(list) }));

const walletPath = fc.constantFrom('/.well-known/openid-credential-issuer', '/nonce', '/token', '/credential');
const pagePath = fc.constantFrom('/', '/auth/github', '/static/theme.css');

let makeApp: Awaited<ReturnType<typeof makeCorsAppFactory>>;
beforeAll(async () => {
  makeApp = await makeCorsAppFactory();
});

describe('Property: Registry CORS headers appear only for exact allow-list matches', () => {
  it('simple requests on Wallet routes get allow-origin iff the Origin equals a list entry, never credentials', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, walletPath, async ({ list, o }, path) => {
        const res = await makeApp(list).request(path, { method: 'POST', headers: { Origin: o } });
        if (list.includes(received(o))) {
          expect(res.headers.get('access-control-allow-origin')).toBe(received(o));
          expect(res.headers.get('access-control-allow-credentials')).toBeNull();
        } else {
          expect(corsHeaders(res)).toEqual([]);
        }
      }),
      { numRuns: 150 },
    );
  });

  it('preflight on Wallet routes succeeds iff the Origin equals a list entry', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, walletPath, async ({ list, o }, path) => {
        const res = await makeApp(list).request(path, {
          method: 'OPTIONS',
          headers: { Origin: o, 'Access-Control-Request-Method': 'POST' },
        });
        if (list.includes(received(o))) {
          expect(res.status).toBe(204);
          expect(res.headers.get('access-control-allow-origin')).toBe(received(o));
          expect(res.headers.get('access-control-allow-methods')).toContain('POST');
        } else {
          expect(corsHeaders(res)).toEqual([]);
        }
      }),
      { numRuns: 150 },
    );
  });

  it('never emits CORS headers on sign-in routes, without an Origin, or with an empty list', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(origin, { maxLength: 5 }), origin, pagePath, walletPath, async (list, o, page, wallet) => {
        const onPage = await makeApp([...list, o]).request(page, { headers: { Origin: o } });
        expect(corsHeaders(onPage)).toEqual([]);
        const noOrigin = await makeApp(list).request(wallet, { method: 'POST' });
        expect(corsHeaders(noOrigin)).toEqual([]);
        const emptyList = await makeApp([]).request(wallet, { method: 'POST', headers: { Origin: o } });
        expect(corsHeaders(emptyList)).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });
});
