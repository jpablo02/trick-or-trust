import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { createHostGuardedFetch, HostNotAllowedError, parseHostOrigin } from './hosts';
import { RUNS } from './testing/constants';

// Feature: wallet, Property 11: No request leaves the host allow-list
// **Validates: Requirements 3.1, 3.2, 3.6, 3.7**

const label = fc.stringMatching(/^[a-z][a-z0-9]{0,9}$/);
const hostname = fc
  .tuple(label, label)
  .map(([a, b]) => `${a}.${b}.example`);
const httpsOrigin = hostname.map((h) => `https://${h}`);
const pathSuffix = fc.stringMatching(/^[a-z0-9]{1,8}$/);

describe('Feature: wallet, Property 11: No request leaves the host allow-list', () => {
  it('guarded fetch rejects any origin outside the allow-list before calling rawFetch', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(httpsOrigin, { maxLength: 5 }),
        httpsOrigin,
        pathSuffix,
        async (allowed, other, path) => {
          fc.pre(!allowed.includes(other));
          const rawFetch = vi.fn(async () => new Response('ok'));
          const guarded = createHostGuardedFetch(() => new Set(allowed), rawFetch as unknown as typeof fetch, {
            timeoutMs: 1000,
          });
          await expect(guarded(`${other}/${path}`)).rejects.toBeInstanceOf(HostNotAllowedError);
          expect(rawFetch).not.toHaveBeenCalled();
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('guarded fetch forwards requests to allowed origins exactly once', async () => {
    await fc.assert(
      fc.asyncProperty(httpsOrigin, pathSuffix, async (origin, path) => {
        const rawFetch = vi.fn(async () => new Response('ok'));
        const guarded = createHostGuardedFetch(() => new Set([origin]), rawFetch as unknown as typeof fetch, {
          timeoutMs: 1000,
        });
        await guarded(`${origin}/${path}`);
        expect(rawFetch).toHaveBeenCalledTimes(1);
      }),
      { numRuns: RUNS },
    );
  });

  it('guarded fetch rejects unparsable inputs before calling rawFetch', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ maxLength: 20 }).filter((s) => !s.includes(':')), async (s) => {
        const rawFetch = vi.fn(async () => new Response('ok'));
        const guarded = createHostGuardedFetch(() => new Set(['https://a.example']), rawFetch as unknown as typeof fetch, {
          timeoutMs: 1000,
        });
        await expect(guarded(s)).rejects.toBeInstanceOf(HostNotAllowedError);
        expect(rawFetch).not.toHaveBeenCalled();
      }),
      { numRuns: RUNS },
    );
  });

  it('parseHostOrigin accepts a bare https origin and returns it unchanged', () => {
    fc.assert(
      fc.property(httpsOrigin, (origin) => {
        expect(parseHostOrigin(origin, false)).toEqual({ ok: true, value: origin });
      }),
      { numRuns: RUNS },
    );
  });

  it('parseHostOrigin rejects non-https schemes, and http only passes on localhost in dev', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('http', 'ftp', 'ws', 'file', 'javascript', 'data'),
        hostname,
        (scheme, h) => {
          expect(parseHostOrigin(`${scheme}://${h}`, true).ok).toBe(false);
          expect(parseHostOrigin(`${scheme}://${h}`, false).ok).toBe(false);
        },
      ),
      { numRuns: RUNS },
    );
    expect(parseHostOrigin('http://localhost:8080', false).ok).toBe(false);
    expect(parseHostOrigin('http://localhost:8080', true).ok).toBe(true);
  });

  it('parseHostOrigin rejects origins with credentials, path, query, fragment or whitespace', () => {
    fc.assert(
      fc.property(
        httpsOrigin,
        pathSuffix,
        fc.constantFrom(
          (o: string, p: string) => `https://${p}:${p}@${o.slice(8)}`,
          (o: string) => `${o}/`,
          (o: string, p: string) => `${o}/${p}`,
          (o: string, p: string) => `${o}?${p}=1`,
          (o: string, p: string) => `${o}#${p}`,
          (o: string) => ` ${o}`,
          (o: string) => `${o} `,
          (o: string) => `${o}\n`,
        ),
        (origin, p, mutate) => {
          expect(parseHostOrigin(mutate(origin, p), false).ok).toBe(false);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('parseHostOrigin rejects empty and over-long input, and arbitrary strings never yield a non-origin', () => {
    expect(parseHostOrigin('', false)).toEqual({ ok: false, error: 'empty' });
    fc.assert(
      fc.property(fc.string({ minLength: 254, maxLength: 400 }), (s) => {
        expect(parseHostOrigin(s, true)).toEqual({ ok: false, error: 'too_long' });
      }),
      { numRuns: RUNS },
    );
    fc.assert(
      fc.property(fc.string({ maxLength: 100 }), fc.boolean(), (s, dev) => {
        const r = parseHostOrigin(s, dev);
        if (r.ok) {
          const u = new URL(r.value);
          expect(r.value).toBe(u.origin);
          expect(u.protocol === 'https:' || (dev && u.protocol === 'http:' && u.hostname === 'localhost')).toBe(true);
        }
      }),
      { numRuns: RUNS },
    );
  });
});
