import { PAYMENT_ASSET, SPEND_WINDOW_MS } from '@trick-or-trust/seal';
import * as fc from 'fast-check';
import { describe, it } from 'vitest';
import { parseBalance, spentWithin, type OutgoingTransfer } from './chain.js';

// Pocket Property: the spent total is the sum of the outgoing transfers strictly inside the rolling 24 hours,
// for any set of transfers, in any order, and any "now".
describe('spentWithin (property)', () => {
  it('equals the sum of the transfers with at > now - 24 hours, whatever their order', () => {
    const transfer = fc.record({
      at: fc.integer({ min: 0, max: 4_000_000_000_000 }),
      amount: fc.integer({ min: 0, max: 1_000_000_000_000 }),
    });
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 4_000_000_000_000 }), fc.array(transfer, { maxLength: 60 }), (now, list) => {
        const transfers: OutgoingTransfer[] = list.map((t, i) => ({ hash: `0x${i}`, to: '0x0', amount: t.amount, at: t.at }));
        const expected = transfers.filter((t) => t.at > now - SPEND_WINDOW_MS).reduce((sum, t) => sum + t.amount, 0);
        return spentWithin(transfers, now) === expected;
      }),
      { numRuns: 300 },
    );
  });

  it('never counts a transfer that is exactly 24 hours old or older', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 4_000_000_000_000 }), fc.integer({ min: 0, max: 10 * SPEND_WINDOW_MS }), (now, age) => {
        const at = now - SPEND_WINDOW_MS - age;
        return spentWithin([{ hash: '0x0', to: '0x0', amount: 1, at }], now) === 0;
      }),
      { numRuns: 200 },
    );
  });
});

// Pocket Property: a balance is read as the exact integer base units, and a value that is not a plain
// non-negative integer string is refused, so no float can reach a money figure.
describe('parseBalance (property)', () => {
  it('reads any plain integer string back as the same number of base units', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 9_007_199_254_740_991 }), (units) => {
        const row = { token: { address_hash: PAYMENT_ASSET }, value: String(units) };
        const result = parseBalance([row]);
        return result.ok && result.value === units;
      }),
      { numRuns: 300 },
    );
  });

  it('refuses any value that contains a decimal point or a sign', () => {
    fc.assert(
      fc.property(
        fc.tuple(fc.integer({ min: 0, max: 1_000_000 }), fc.integer({ min: 0, max: 999 })),
        ([whole, frac]) => {
          const decimal = { token: { address_hash: PAYMENT_ASSET }, value: `${whole}.${frac}` };
          const signed = { token: { address_hash: PAYMENT_ASSET }, value: `-${whole}` };
          return parseBalance([decimal]).ok === false && parseBalance([signed]).ok === false;
        },
      ),
      { numRuns: 200 },
    );
  });
});
