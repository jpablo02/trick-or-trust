import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { selectMandate, type VerifiedMandate } from './select.js';
import { idArb, mandateArb, ORIGIN, OTHER_ORIGIN, PAYER, verifiedMandate } from './testing/arbitraries.js';

const RUNS = { numRuns: 300 };
const origins = fc.constantFrom(ORIGIN, OTHER_ORIGIN, 'https://third.example');

/** Reference: sort by iat descending, then id ascending, keep the exact origin. */
function reference(list: readonly VerifiedMandate[], origin: string): VerifiedMandate | undefined {
  return [...list]
    .filter((m) => m.limits.counterparty === origin)
    .sort((a, b) => b.iat - a.iat || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0];
}

describe('Feature: agent-payments, Property 14: selection', () => {
  it('picks the latest iat, then the smallest id, only for an exactly equal counterparty', () => {
    fc.assert(
      fc.property(fc.array(mandateArb(origins, fc.constant(PAYER)), { maxLength: 8 }), origins, (list, origin) => {
        const picked = selectMandate(list, origin);
        const expected = reference(list, origin);
        expect(picked?.limits.counterparty ?? origin).toBe(origin);
        expect(picked?.id).toBe(expected?.id);
        expect(picked?.iat).toBe(expected?.iat);
      }),
      RUNS,
    );
  });

  it('does not depend on the order of the candidates', () => {
    fc.assert(
      fc.property(
        fc.array(mandateArb(fc.constant(ORIGIN), fc.constant(PAYER)), { minLength: 1, maxLength: 8 }),
        fc.nat(),
        (list, seed) => {
          const rotated = [...list.slice(seed % list.length), ...list.slice(0, seed % list.length)];
          const reversed = [...list].reverse();
          const a = selectMandate(list, ORIGIN);
          expect(selectMandate(rotated, ORIGIN)).toEqual(a);
          expect(selectMandate(reversed, ORIGIN)).toEqual(a);
        },
      ),
      RUNS,
    );
  });

  it('breaks an iat tie by the smallest id', () => {
    fc.assert(
      fc.property(fc.uniqueArray(idArb, { minLength: 2, maxLength: 6 }), fc.integer({ min: 1, max: 2_000_000_000 }), (ids, iat) => {
        const list = ids.map((id) => verifiedMandate({ id, iat }));
        expect(selectMandate(list, ORIGIN)?.id).toBe([...ids].sort()[0]);
      }),
      RUNS,
    );
  });

  it('never matches a counterparty that is not exactly equal (case, port, path, scheme)', () => {
    const list = [verifiedMandate({ limits: { counterparty: ORIGIN } })];
    for (const origin of ['https://SHOP.example', 'https://shop.example:8443', 'https://shop.example/', 'http://shop.example', 'https://shop.example.', '']) {
      expect(selectMandate(list, origin), origin).toBeUndefined();
    }
  });

  it('ignores a candidate that is not a payment mandate or is malformed, and never throws', () => {
    const good = verifiedMandate();
    const nonPayment = { ...good, id: 'a', limits: { ...good.limits, action: 'book.meeting' } } as unknown as VerifiedMandate;
    expect(selectMandate([nonPayment], ORIGIN)).toBeUndefined();
    fc.assert(
      fc.property(fc.anything(), fc.anything(), (list, origin) => {
        expect(() => selectMandate(list as never, origin as never)).not.toThrow();
      }),
      RUNS,
    );
  });
});
