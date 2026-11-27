import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { authorize } from './limits.js';
import { arbGarbage } from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';
import { MAX_PAYMENT_UNITS, PAYMENT_ASSET, PAYMENT_NETWORK } from './types.js';
import type { PaymentMandateLimits, PaymentRequest } from './types.js';

const arbAddress = fc.stringMatching(/^[0-9a-fA-F]{40}$/).map((h) => `0x${h}`);
const arbLimits: fc.Arbitrary<PaymentMandateLimits> = fc
  .record({
    host: fc.stringMatching(/^[a-z][a-z0-9]{0,10}(\.[a-z]{2,5})?$/),
    scheme: fc.constantFrom('http', 'https'),
    perPayment: fc.integer({ min: 1, max: MAX_PAYMENT_UNITS }),
    extraDay: fc.integer({ min: 0, max: MAX_PAYMENT_UNITS }),
    payerAddress: arbAddress,
    notBefore: fc.integer({ min: 1_600_000_000_000, max: 2_000_000_000_000 }),
    windowMs: fc.integer({ min: 1, max: 30 * 86_400_000 }),
  })
  .map((r) => ({
    action: 'x402.pay' as const,
    counterparty: `${r.scheme}://${r.host}`,
    maxAmountPerPayment: r.perPayment,
    maxAmountPerDay: Math.min(MAX_PAYMENT_UNITS, r.perPayment + r.extraDay),
    payerAddress: r.payerAddress,
    notBefore: r.notBefore,
    notAfter: r.notBefore + r.windowMs,
  }));

const swapCase = (s: string, bits: boolean[]): string =>
  [...s].map((c, i) => (bits[i % Math.max(bits.length, 1)] ? (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()) : c)).join('');

/** A request that is valid for `limits`. */
const validRequest = (l: PaymentMandateLimits, amount = l.maxAmountPerPayment, start = l.notBefore): PaymentRequest => ({
  action: 'x402.pay',
  counterparty: l.counterparty,
  start,
  payment: { network: PAYMENT_NETWORK, asset: PAYMENT_ASSET, amount, payer: l.payerAddress },
});

const arbBits = fc.array(fc.boolean(), { minLength: 1, maxLength: 12 });

describe('Feature: agent-payments, Property 1: per-payment limit', () => {
  it('amount > max fails with amount_exceeded, amount <= max succeeds', () => {
    fc.assert(
      fc.property(arbLimits, fc.double({ min: 0, max: 1, noNaN: true }), fc.boolean(), (l, frac, over) => {
        const amount = over
          ? l.maxAmountPerPayment + 1 + Math.floor(frac * 1_000_000)
          : Math.max(1, Math.floor(frac * l.maxAmountPerPayment));
        const out = authorize(validRequest(l, amount, l.notBefore + Math.floor(frac * (l.notAfter - l.notBefore - 1))), l);
        if (over) expect(out).toEqual({ ok: false, reason: 'amount_exceeded' });
        else expect(out).toEqual({ ok: true, value: l });
      }),
      { numRuns: RUNS },
    );
  });

  it('is exact at the boundary', () => {
    fc.assert(
      fc.property(arbLimits, (l) => {
        expect(authorize(validRequest(l, l.maxAmountPerPayment), l).ok).toBe(true);
        expect(authorize(validRequest(l, l.maxAmountPerPayment + 1), l)).toEqual({ ok: false, reason: 'amount_exceeded' });
      }),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: agent-payments, Property 3: allow-list', () => {
  it('any network other than PAYMENT_NETWORK is always rejected', () => {
    fc.assert(
      fc.property(
        arbLimits,
        fc.oneof(fc.string(), fc.constantFrom('eip155:8453', 'eip155:1', 'eip155:84531', 'EIP155:84532', ' eip155:84532', 'eip155:84532 ', '')),
        (l, network) => {
          fc.pre(network !== PAYMENT_NETWORK);
          const r = validRequest(l);
          expect(authorize({ ...r, payment: { ...r.payment, network } }, l)).toEqual({ ok: false, reason: 'network_not_allowed' });
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('any asset other than PAYMENT_ASSET (ignoring letter case) is always rejected', () => {
    fc.assert(
      fc.property(
        arbLimits,
        fc.oneof(
          fc.string(),
          arbAddress,
          fc.constantFrom('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', '', PAYMENT_ASSET.slice(0, -1), `${PAYMENT_ASSET}0`, ` ${PAYMENT_ASSET}`),
        ),
        (l, asset) => {
          fc.pre(asset.toLowerCase() !== PAYMENT_ASSET.toLowerCase());
          const r = validRequest(l);
          expect(authorize({ ...r, payment: { ...r.payment, asset } }, l)).toEqual({ ok: false, reason: 'asset_not_allowed' });
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('any case change of the asset passes', () => {
    fc.assert(
      fc.property(arbLimits, arbBits, (l, bits) => {
        const r = validRequest(l);
        expect(authorize({ ...r, payment: { ...r.payment, asset: swapCase(PAYMENT_ASSET, bits) } }, l).ok).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });

  it('a wrong network or asset is rejected whatever the other fields are', () => {
    fc.assert(
      fc.property(arbLimits, fc.string(), fc.integer({ min: -5, max: 2_000_000_000_000 }), (l, network, amount) => {
        fc.pre(network !== PAYMENT_NETWORK);
        const r = validRequest(l, amount);
        expect(authorize({ ...r, payment: { ...r.payment, network } }, l).ok).toBe(false);
      }),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: agent-payments, Property 4: payer binding', () => {
  it('any payer other than payerAddress (ignoring case) fails with payer_not_allowed', () => {
    fc.assert(
      fc.property(arbLimits, fc.oneof(arbAddress, fc.string(), fc.constant('')), (l, payer) => {
        fc.pre(payer.toLowerCase() !== l.payerAddress.toLowerCase());
        const r = validRequest(l);
        expect(authorize({ ...r, payment: { ...r.payment, payer } }, l)).toEqual({ ok: false, reason: 'payer_not_allowed' });
      }),
      { numRuns: RUNS },
    );
  });

  it('the payer matches ignoring letter case', () => {
    fc.assert(
      fc.property(arbLimits, arbBits, (l, bits) => {
        const r = validRequest(l);
        expect(authorize({ ...r, payment: { ...r.payment, payer: swapCase(l.payerAddress, bits) } }, l).ok).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: agent-payments, Property 5: date window', () => {
  it('start outside [notBefore, notAfter) fails with outside_date_range; inside succeeds', () => {
    fc.assert(
      fc.property(arbLimits, fc.integer({ min: -3, max: 3 }), fc.boolean(), (l, delta, atEnd) => {
        const start = (atEnd ? l.notAfter : l.notBefore) + delta;
        const inside = start >= l.notBefore && start < l.notAfter;
        const out = authorize(validRequest(l, 1, start), l);
        if (inside) expect(out.ok).toBe(true);
        else expect(out).toEqual({ ok: false, reason: 'outside_date_range' });
      }),
      { numRuns: RUNS },
    );
  });

  it('start === notAfter is rejected (an instant, as verifyMandate treats now >= notAfter as expired)', () => {
    fc.assert(
      fc.property(arbLimits, (l) => {
        expect(authorize(validRequest(l, 1, l.notAfter), l)).toEqual({ ok: false, reason: 'outside_date_range' });
        expect(authorize(validRequest(l, 1, l.notBefore), l).ok).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: agent-payments, Property 6: counterparty', () => {
  it('a request for another counterparty is always rejected', () => {
    fc.assert(
      fc.property(arbLimits, fc.string(), (l, counterparty) => {
        fc.pre(counterparty !== l.counterparty);
        expect(authorize({ ...validRequest(l), counterparty }, l)).toEqual({ ok: false, reason: 'counterparty_not_allowed' });
      }),
      { numRuns: RUNS },
    );
  });

  it('only an exactly equal counterparty passes (no trailing slash, no case change)', () => {
    fc.assert(
      fc.property(arbLimits, (l) => {
        for (const counterparty of [`${l.counterparty}/`, l.counterparty.toUpperCase(), `${l.counterparty} `]) {
          if (counterparty === l.counterparty) continue;
          expect(authorize({ ...validRequest(l), counterparty }, l)).toEqual({ ok: false, reason: 'counterparty_not_allowed' });
        }
      }),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: agent-payments, Property 7: authorize is total and fails closed', () => {
  it('never throws, and never accepts a malformed request', () => {
    fc.assert(
      fc.property(arbLimits, arbGarbage, (l, garbage) => {
        expect(() => authorize(garbage, l)).not.toThrow();
        expect(authorize(garbage, l).ok).toBe(false);
        expect(() => authorize(validRequest(l), garbage)).not.toThrow();
        expect(authorize(validRequest(l), garbage).ok).toBe(false);
      }),
      { numRuns: RUNS },
    );
  });

  it('malformed payment fields give invalid_input', () => {
    fc.assert(
      fc.property(
        arbLimits,
        fc.constantFrom<unknown>(undefined, null, 'x', 5, [], { network: 1 }),
        fc.constantFrom<unknown>(0, -1, 1.5, Number.NaN, Infinity, 2 ** 53, '5', null, undefined),
        (l, payment, amount) => {
          const r = validRequest(l);
          expect(authorize({ ...r, payment }, l)).toEqual({ ok: false, reason: 'invalid_input' });
          expect(authorize({ ...r, payment: { ...r.payment, amount } }, l)).toEqual({ ok: false, reason: 'invalid_input' });
          expect(authorize({ ...r, start: 1.5 }, l)).toEqual({ ok: false, reason: 'invalid_input' });
          expect(authorize({ ...r, counterparty: 5 }, l)).toEqual({ ok: false, reason: 'invalid_input' });
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('invalid payment limits give invalid_input', () => {
    fc.assert(
      fc.property(arbLimits, fc.constantFrom('maxAmountPerPayment', 'maxAmountPerDay', 'payerAddress', 'counterparty', 'notBefore', 'notAfter'), (l, key) => {
        const broken = { ...l, [key]: key === 'counterparty' ? 'https://x.example/path' : null };
        expect(authorize(validRequest(l), broken)).toEqual({ ok: false, reason: 'invalid_input' });
        expect(authorize(validRequest(l), { ...l, maxDurationMinutes: 60 })).toEqual({ ok: false, reason: 'invalid_input' });
      }),
      { numRuns: RUNS },
    );
  });

  it('a non-payment request against payment limits is action_not_allowed, whatever else it holds', () => {
    fc.assert(
      fc.property(arbLimits, fc.string({ minLength: 1 }), fc.anything(), (l, action, extra) => {
        fc.pre(action !== 'x402.pay');
        const request = { action, counterparty: l.counterparty, start: l.notBefore, durationMinutes: 5, extra };
        expect(authorize(request, l)).toEqual({ ok: false, reason: 'action_not_allowed' });
      }),
      { numRuns: RUNS },
    );
  });

  it('follows the failure order when several things are wrong', () => {
    fc.assert(
      fc.property(arbLimits, (l) => {
        const bad = {
          action: 'x402.pay',
          counterparty: `${l.counterparty}.evil`,
          start: l.notAfter + 5,
          payment: { network: 'eip155:1', asset: '0x0', amount: l.maxAmountPerPayment + 1, payer: '0x0' },
        };
        const steps: Array<[Partial<typeof bad.payment> & { counterparty?: string }, string]> = [
          [{}, 'counterparty_not_allowed'],
          [{ counterparty: l.counterparty }, 'network_not_allowed'],
          [{ counterparty: l.counterparty, network: PAYMENT_NETWORK }, 'asset_not_allowed'],
          [{ counterparty: l.counterparty, network: PAYMENT_NETWORK, asset: PAYMENT_ASSET }, 'payer_not_allowed'],
          [{ counterparty: l.counterparty, network: PAYMENT_NETWORK, asset: PAYMENT_ASSET, payer: l.payerAddress }, 'amount_exceeded'],
          [
            { counterparty: l.counterparty, network: PAYMENT_NETWORK, asset: PAYMENT_ASSET, payer: l.payerAddress, amount: 1 },
            'outside_date_range',
          ],
        ];
        for (const [fix, reason] of steps) {
          const { counterparty, ...payment } = fix;
          const request = { ...bad, counterparty: counterparty ?? bad.counterparty, payment: { ...bad.payment, ...payment } };
          expect(authorize(request, l)).toEqual({ ok: false, reason });
        }
      }),
      { numRuns: RUNS },
    );
  });
});
