import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { NonceBook } from './challenge.js';

const T0 = 1_800_000_000_000;

describe('Feature: gatekeeper, Property 3: Nonce rules', () => {
  /** **Validates: Requirements 4.1 to 4.8, 6.14** */
  it('unknown, expired, used or concurrently reserved nonces are rejected; accepted at most once', () => {
    type Op =
      | { k: 'issue'; dt: number }
      | { k: 'reserve'; i: number; dt: number }
      | { k: 'commit'; i: number }
      | { k: 'release'; i: number }
      | { k: 'unknown' };
    const op = fc.oneof(
      fc.record({ k: fc.constant('issue' as const), dt: fc.integer({ min: 0, max: 100_000 }) }),
      fc.record({ k: fc.constant('reserve' as const), i: fc.nat(20), dt: fc.integer({ min: 0, max: 100_000 }) }),
      fc.record({ k: fc.constant('commit' as const), i: fc.nat(20) }),
      fc.record({ k: fc.constant('release' as const), i: fc.nat(20) }),
      fc.record({ k: fc.constant('unknown' as const) }),
    );
    fc.assert(
      fc.property(
        fc.integer({ min: 30, max: 300 }),
        fc.integer({ min: 1, max: 8 }),
        fc.array(op as fc.Arbitrary<Op>, { maxLength: 60 }),
        (lifetime, max, ops) => {
          let now = T0;
          const book = new NonceBook({ clock: () => now, lifetimeSeconds: lifetime, maxEntries: max });
          const issued: { nonce: string; expMs: number }[] = [];
          const reserved = new Set<string>();
          const committed = new Set<string>();
          for (const o of ops) {
            if (o.k === 'issue') {
              now += o.dt;
              const c = book.issue();
              expect(c.nonce).toMatch(/^[A-Za-z0-9_-]{22}$/);
              expect(c.exp * 1000 - now).toBeLessThanOrEqual(lifetime * 1000);
              expect(c.exp * 1000 - now).toBeGreaterThan((lifetime - 1) * 1000);
              issued.push({ nonce: c.nonce, expMs: c.exp * 1000 });
            } else if (o.k === 'reserve') {
              now += o.dt;
              const target = issued[o.i % Math.max(issued.length, 1)];
              if (target === undefined) continue;
              const r = book.reserve(target.nonce);
              if (target.expMs <= now) expect(r).not.toBe('reserved');
              if (reserved.has(target.nonce) || committed.has(target.nonce)) expect(r).not.toBe('reserved');
              if (r === 'reserved') reserved.add(target.nonce);
            } else if (o.k === 'commit') {
              const target = issued[o.i % Math.max(issued.length, 1)];
              if (target === undefined) continue;
              if (book.commit(target.nonce)) {
                expect(reserved.has(target.nonce)).toBe(true);
                reserved.delete(target.nonce);
                committed.add(target.nonce);
              }
            } else if (o.k === 'release') {
              const target = issued[o.i % Math.max(issued.length, 1)];
              if (target === undefined) continue;
              if (book.release(target.nonce)) reserved.delete(target.nonce);
            } else {
              expect(book.reserve('~'.repeat(22))).toBe('unknown');
            }
            expect(book.size).toBeLessThanOrEqual(max);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('a nonce is accepted by the Seal store at most once, even with concurrent consumers', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 2, max: 10 }), async (n) => {
        const book = new NonceBook({ clock: () => T0 });
        const store = book.asNonceStore();
        const { nonce } = book.issue();
        const results = await Promise.all(Array.from({ length: n }, () => store.consume(nonce)));
        expect(results.filter((r) => r === 'consumed')).toHaveLength(1);
      }),
      { numRuns: 100 },
    );
  });
});
