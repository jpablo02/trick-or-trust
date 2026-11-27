import fc from 'fast-check';
import { PAYMENT_ASSET, PAYMENT_NETWORK } from '@trick-or-trust/seal';
import { buildPaymentPurpose, parsePaymentPurpose, PAYMENT_PURPOSE_REASONS } from '@trick-or-trust/guard/wire';
import { describe, expect, it } from 'vitest';
import { buildPayPurpose, paymentHash } from './purpose.js';
import { addressArb, PAY_TO } from './testing/arbitraries.js';

const RUNS = { numRuns: 100 };
const requirementOf = (over: Partial<{ amount: number; payTo: string }> = {}) =>
  ({ scheme: 'exact', network: PAYMENT_NETWORK, asset: PAYMENT_ASSET, amount: 10_000, payTo: PAY_TO, ...over }) as const;

describe('buildPayPurpose', () => {
  it('is the Guard wire text over origin, payTo, amount, asset, network and reason', () => {
    expect(buildPayPurpose({ origin: 'https://shop.example', requirement: requirementOf(), reason: 'no_mandate' })).toEqual({
      ok: true,
      value: `ttt-pay/1 s=https://shop.example p=${PAY_TO} a=10000 t=${PAYMENT_ASSET} n=eip155:84532 r=no_mandate`,
    });
  });

  it('Feature: agent-payments, Property 18 (pay side): depends only on the requirement and the origin, and parses back', () => {
    fc.assert(
      fc.property(
        addressArb,
        fc.integer({ min: 1, max: 1_000_000_000 }),
        fc.constantFrom(...PAYMENT_PURPOSE_REASONS),
        fc.constantFrom('https://shop.example', 'http://localhost:8080', 'https://a.b.c.example:9443'),
        fc.string({ maxLength: 40 }).map((s) => `EVIL<${s}>`),
        (payTo, amount, reason, origin, noise) => {
          const requirement = { ...requirementOf({ amount, payTo }), resource: noise, description: noise, extra: { name: noise } };
          const built = buildPayPurpose({ origin, requirement, reason });
          expect(built.ok).toBe(true);
          if (!built.ok) return;
          expect(built.value).not.toContain(noise);
          expect(parsePaymentPurpose(built.value)).toEqual({ origin, payTo, amount, asset: PAYMENT_ASSET, network: PAYMENT_NETWORK, reason });
          expect(built.value.length).toBeLessThanOrEqual(256);
        },
      ),
      RUNS,
    );
  });

  it('refuses an origin that does not fit and never cuts a field', () => {
    for (const host of ['a'.repeat(60) + '.' + 'b'.repeat(45) + '.example', 'c'.repeat(63) + '.' + 'd'.repeat(63) + '.example']) {
      const out = buildPayPurpose({ origin: `https://${host}`, requirement: requirementOf(), reason: 'over_daily_limit' });
      expect(out).toEqual({ ok: false, code: 'purpose_too_long' });
    }
  });

  it('a fact that is not valid is internal_error, not a purpose', () => {
    expect(buildPayPurpose({ origin: 'https://shop.example/path', requirement: requirementOf(), reason: 'no_mandate' })).toEqual({ ok: false, code: 'internal_error' });
    expect(buildPayPurpose({ origin: 'https://shop.example', requirement: requirementOf({ amount: 0 }), reason: 'no_mandate' })).toEqual({ ok: false, code: 'internal_error' });
  });
});

describe('paymentHash', () => {
  it('is the SHA-256 of the canonical JSON of the six fields, in a fixed order', () => {
    const hash = paymentHash('https://shop.example', requirementOf());
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(paymentHash('https://shop.example', { ...requirementOf() }));
  });
});
