// Test support only: fast-check generators shared by the pay property tests.
import fc from 'fast-check';
import { MAX_PAYMENT_UNITS, PAYMENT_ACTION, PAYMENT_ASSET, PAYMENT_NETWORK } from '@trick-or-trust/seal';
import type { PaymentMandateLimits } from '@trick-or-trust/seal';
import type { VerifiedMandate } from '../select.js';

export const NOW = 1_800_000_000_000;
export const ORIGIN = 'https://shop.example';
export const OTHER_ORIGIN = 'https://other.example';
export const PAYER = '0x1111111111111111111111111111111111111111';
export const PAY_TO = '0x2222222222222222222222222222222222222222';
export const DAY_MS = 86_400_000;

export const addressArb = fc.stringMatching(/^0x[0-9a-fA-F]{40}$/);
export const idArb = fc.stringMatching(/^[a-z0-9-]{4,12}$/);

export function goodRequirement(amount: number | string = 10_000): Record<string, unknown> {
  return {
    scheme: 'exact',
    network: PAYMENT_NETWORK,
    asset: PAYMENT_ASSET,
    amount: String(amount),
    payTo: PAY_TO,
  };
}

export function paymentLimits(over: Partial<PaymentMandateLimits> = {}): PaymentMandateLimits {
  return {
    action: PAYMENT_ACTION,
    counterparty: ORIGIN,
    maxAmountPerPayment: 50_000,
    maxAmountPerDay: 200_000,
    payerAddress: PAYER,
    notBefore: NOW - DAY_MS,
    notAfter: NOW + 7 * DAY_MS,
    ...over,
  };
}

export function verifiedMandate(over: Omit<Partial<VerifiedMandate>, 'limits'> & { limits?: Partial<PaymentMandateLimits> } = {}): VerifiedMandate {
  const { limits, ...rest } = over;
  return { id: 'mandate-1', iat: 1_799_000_000, exp: 1_800_600_000, ...rest, limits: paymentLimits(limits) };
}

/** Valid payment limits for `counterparty`, with the window around `NOW` (before or after it). */
export function limitsArb(counterparty: fc.Arbitrary<string>, payer: fc.Arbitrary<string> = addressArb): fc.Arbitrary<PaymentMandateLimits> {
  return fc
    .record({
      counterparty,
      perPayment: fc.integer({ min: 1, max: MAX_PAYMENT_UNITS }),
      extra: fc.integer({ min: 0, max: MAX_PAYMENT_UNITS }),
      payerAddress: payer,
      before: fc.integer({ min: -10 * DAY_MS, max: 10 * DAY_MS }),
      length: fc.integer({ min: 1, max: 20 * DAY_MS }),
    })
    .map(({ counterparty: c, perPayment, extra, payerAddress, before, length }) => ({
      action: PAYMENT_ACTION,
      counterparty: c,
      maxAmountPerPayment: perPayment,
      maxAmountPerDay: Math.min(MAX_PAYMENT_UNITS, perPayment + extra),
      payerAddress,
      notBefore: NOW + before,
      notAfter: NOW + before + length,
    }));
}

export function mandateArb(counterparty: fc.Arbitrary<string>, payer: fc.Arbitrary<string> = addressArb): fc.Arbitrary<VerifiedMandate> {
  return fc
    .record({
      id: idArb,
      iat: fc.integer({ min: 1_700_000_000, max: 1_800_000_000 }),
      limits: limitsArb(counterparty, payer),
    })
    .map(({ id, iat, limits }) => ({ id, iat, exp: iat + 86_400, limits }));
}
