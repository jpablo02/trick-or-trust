import fc from 'fast-check';
import { MAX_PAYMENT_UNITS, PAYMENT_ASSET, PAYMENT_NETWORK } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { parseRequirement } from './requirement.js';

const RUNS = { numRuns: 300 };
const address = fc.stringMatching(/^0x[0-9a-fA-F]{40}$/);
const good = (amount: string, payTo: string) => ({ scheme: 'exact', network: PAYMENT_NETWORK, asset: PAYMENT_ASSET, amount, payTo });

describe('Feature: agent-payments, Property 13: requirement parse (decision step 1)', () => {
  it('accepts exactly the integers 1..1000000000 written as plain digits', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: MAX_PAYMENT_UNITS }), address, (amount, payTo) => {
        const result = parseRequirement(good(String(amount), payTo));
        expect(result).toEqual({
          ok: true,
          value: { scheme: 'exact', network: PAYMENT_NETWORK, asset: PAYMENT_ASSET, amount, payTo },
        });
      }),
      RUNS,
    );
  });

  it('refuses any amount text that is not a canonical decimal in range', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.string({ unit: 'binary' }), fc.integer().map(String), fc.double().map(String)), address, (amount, payTo) => {
        const result = parseRequirement(good(amount, payTo));
        const canonical = /^[1-9][0-9]{0,9}$/.test(amount) && Number(amount) <= MAX_PAYMENT_UNITS;
        expect(result.ok).toBe(canonical);
        if (!result.ok) expect(result.code).toBe('amount_invalid');
      }),
      RUNS,
    );
  });

  it('refuses any network or asset other than Base Sepolia test USDC, whatever else holds', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.string(), fc.integer({ min: 0, max: 999_999 }).map((n) => `eip155:${n}`)),
        address,
        address,
        (network, asset, payTo) => {
          fc.pre(network !== PAYMENT_NETWORK);
          expect(parseRequirement({ ...good('1000', payTo), network }).ok).toBe(false);
          fc.pre(asset.toLowerCase() !== PAYMENT_ASSET.toLowerCase());
          expect(parseRequirement({ ...good('1000', payTo), asset }).ok).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it('never throws for any value', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = parseRequirement(value);
        expect(typeof result.ok).toBe('boolean');
      }),
      RUNS,
    );
  });
});
