// Feature: agent-payments, Property 18: Purpose from facts only
// **Validates: Requirements 11.2, 11.3, 15.1, 15.2**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  buildPaymentPurpose,
  MAX_PAYMENT_PURPOSE_LENGTH,
  MAX_PURPOSE_ORIGIN_LENGTH,
  parsePaymentPurpose,
  PAYMENT_PURPOSE_REASONS,
  type PaymentPurpose,
} from './payment-purpose.js';

const HEX = '0123456789abcdefABCDEF'.split('');
const addressArb = fc
  .array(fc.constantFrom(...HEX), { minLength: 40, maxLength: 40 })
  .map((c) => `0x${c.join('')}`);
const labelArb = fc.stringMatching(/^[a-z0-9](?:[a-z0-9-]{0,20}[a-z0-9])?$/);
const originArb = fc
  .tuple(
    fc.constantFrom('https', 'http'),
    fc.array(labelArb, { minLength: 1, maxLength: 6 }),
    fc.constantFrom('example', 'test', 'shop'),
    fc.option(fc.integer({ min: 1, max: 65535 }), { nil: undefined }),
  )
  .map(([scheme, labels, tld, port]) => new URL(`${scheme}://${labels.join('.')}.${tld}${port ? `:${port}` : ''}/`).origin);
const networkArb = fc.oneof(
  fc.constant('eip155:84532'),
  fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }).map((n) => `eip155:${n}`),
);
const factsArb: fc.Arbitrary<PaymentPurpose> = fc.record({
  origin: originArb,
  payTo: addressArb,
  amount: fc.integer({ min: 1, max: 1_000_000_000 }),
  asset: fc.oneof(fc.constant('0x036CbD53842c5426634e7929541eC2318f3dCF7e'), addressArb),
  network: networkArb,
  reason: fc.constantFrom(...PAYMENT_PURPOSE_REASONS),
});
const expectedText = (f: PaymentPurpose): string =>
  `ttt-pay/1 s=${f.origin} p=${f.payTo} a=${f.amount} t=${f.asset} n=${f.network} r=${f.reason}`;
const fits = (f: PaymentPurpose): boolean =>
  f.origin.length <= MAX_PURPOSE_ORIGIN_LENGTH && expectedText(f).length <= MAX_PAYMENT_PURPOSE_LENGTH;

describe('Feature: agent-payments, Property 18: Purpose from facts only', () => {
  it('build gives the fixed grammar or purpose_too_long, never a shorter text; parse(build(x)) = x', () => {
    fc.assert(
      fc.property(factsArb, (facts) => {
        const built = buildPaymentPurpose(facts);
        if (fits(facts)) {
          expect(built).toEqual({ ok: true, value: expectedText(facts) });
          if (built.ok) expect(parsePaymentPurpose(built.value)).toEqual(facts);
        } else {
          expect(built).toEqual({ ok: false, error: 'purpose_too_long' });
        }
      }),
      { numRuns: 300 },
    );
  });

  it('the worst case of the design fits exactly in 256 characters', () => {
    const origin = `https://${'a'.repeat(MAX_PURPOSE_ORIGIN_LENGTH - 'https://'.length - '.example'.length)}.example`;
    expect(origin.length).toBe(105);
    const facts: PaymentPurpose = {
      origin,
      payTo: `0x${'a'.repeat(40)}`,
      amount: 1_000_000_000,
      asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
      network: 'eip155:84532',
      reason: 'over_payment_limit',
    };
    const built = buildPaymentPurpose(facts);
    expect(built.ok && built.value.length).toBe(256);
    expect(buildPaymentPurpose({ ...facts, origin: `https://b${origin.slice('https://'.length)}` })).toEqual({
      ok: false,
      error: 'purpose_too_long',
    });
  });

  it('depends only on the facts: extra agent text on the input never reaches the purpose', () => {
    fc.assert(
      fc.property(factsArb, fc.dictionary(fc.string({ minLength: 1, maxLength: 8 }), fc.string()), fc.string({ minLength: 3 }), (facts, extra, injected) => {
        const noisy = { ...extra, explanation: `INJECT_${injected}`, note: `INJECT_${injected}`, ...facts };
        const a = buildPaymentPurpose(facts);
        const b = buildPaymentPurpose(noisy);
        expect(b).toEqual(a);
        if (b.ok) expect(b.value).not.toContain('INJECT_');
      }),
      { numRuns: 200 },
    );
  });

  it('build rejects malformed facts and never throws', () => {
    fc.assert(
      fc.property(
        fc.record({
          origin: fc.oneof(originArb, fc.string(), fc.anything()),
          payTo: fc.oneof(addressArb, fc.string(), fc.anything()),
          amount: fc.oneof(fc.integer({ min: 1, max: 1_000_000_000 }), fc.anything(), fc.double()),
          asset: fc.oneof(addressArb, fc.string()),
          network: fc.oneof(networkArb, fc.string()),
          reason: fc.oneof(fc.constantFrom(...PAYMENT_PURPOSE_REASONS), fc.string()),
        }),
        (facts) => {
          const built = buildPaymentPurpose(facts as unknown as PaymentPurpose);
          if (built.ok) {
            expect(built.value.length).toBeLessThanOrEqual(256);
            expect(parsePaymentPurpose(built.value)).toEqual(facts);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it('parse is total and strict: any accepted text is exactly the canonical text of its facts', () => {
    const near = factsArb.chain((f) => {
      const text = expectedText(f);
      return fc.oneof(
        fc.constant(text),
        fc.tuple(fc.nat(text.length), fc.string({ minLength: 1, maxLength: 3 })).map(([i, s]) => text.slice(0, i) + s + text.slice(i)),
        fc.nat(Math.max(0, text.length - 1)).map((i) => text.slice(0, i) + text.slice(i + 1)),
        fc.constantFrom(` ${text}`, `${text} `, `${text}\n`, text.replace(' ', '  '), text.toUpperCase(), text.replace('s=', 'S=')),
      );
    });
    fc.assert(
      fc.property(fc.oneof(near, fc.string({ maxLength: 300 }), fc.anything()), (input) => {
        const parsed = parsePaymentPurpose(input);
        if (parsed !== undefined) {
          expect(typeof input).toBe('string');
          expect(buildPaymentPurpose(parsed)).toEqual({ ok: true, value: input });
        }
      }),
      { numRuns: 500 },
    );
  });

  it('accepts other networks and assets so the Wallet can show them', () => {
    const facts: PaymentPurpose = {
      origin: 'https://shop.example',
      payTo: `0x${'1'.repeat(40)}`,
      amount: 50000,
      asset: `0x${'F'.repeat(40)}`,
      network: 'eip155:1',
      reason: 'no_mandate',
    };
    const built = buildPaymentPurpose(facts);
    expect(built.ok).toBe(true);
    if (built.ok) expect(parsePaymentPurpose(built.value)).toEqual(facts);
  });

  it('fixed examples', () => {
    const ok = 'ttt-pay/1 s=https://shop.example p=0x1111111111111111111111111111111111111111 a=50000 t=0x036CbD53842c5426634e7929541eC2318f3dCF7e n=eip155:84532 r=over_daily_limit';
    expect(parsePaymentPurpose(ok)).toEqual({
      origin: 'https://shop.example',
      payTo: '0x1111111111111111111111111111111111111111',
      amount: 50000,
      asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
      network: 'eip155:84532',
      reason: 'over_daily_limit',
    });
    for (const bad of [
      ok.replace('a=50000', 'a=050000'),
      ok.replace('a=50000', 'a=0'),
      ok.replace('a=50000', 'a=1000000001'),
      ok.replace('a=50000', 'a=5e4'),
      ok.replace('https://shop.example', 'https://shop.example/'),
      ok.replace('https://shop.example', 'https://SHOP.example'),
      ok.replace('https://shop.example', 'https://shop.example:443'),
      ok.replace('https://shop.example', 'https://u@shop.example'),
      ok.replace('https://shop.example', 'ftp://shop.example'),
      ok.replace('r=over_daily_limit', 'r=approved'),
      ok.replace('n=eip155:84532', 'n=solana:1'),
      ok.replace('n=eip155:84532', 'n=eip155:084532'),
      ok.replace('ttt-pay/1', 'ttt-pay/2'),
      ok.replace(' p=', ' p= '),
    ]) {
      expect(parsePaymentPurpose(bad), bad).toBeUndefined();
    }
    expect(buildPaymentPurpose({ ...parsePaymentPurpose(ok)!, amount: 1.5 })).toEqual({ ok: false, error: 'invalid_field' });
  });
});
