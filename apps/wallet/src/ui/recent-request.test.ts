import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { summarizeRequest } from './recent-request.js';

const SHOP = 'https://library.pablodrum.xyz';
const PAYEE = '0x1111111111111111111111111111111111111111';
const TEST_USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';

/** A payment purpose in the shape the pay tool writes, with the amount in USDC base units. */
const purposeWith = (units: string, origin = SHOP): string =>
  `ttt-pay/2 s=${origin} p=${PAYEE} a=${units} t=${TEST_USDC} n=eip155:84532 r=over_payment_limit k=abc`;

describe('summarizeRequest', () => {
  it('reads the shop host and the amount in USDC from a payment purpose', () => {
    expect(summarizeRequest(purposeWith('30000'))).toEqual({ amount: '0.03', shop: 'library.pablodrum.xyz' });
  });

  it('keeps a port in the shop and drops trailing zeros from the amount', () => {
    expect(summarizeRequest(purposeWith('500000', 'http://localhost:8787'))).toEqual({
      amount: '0.5',
      shop: 'localhost:8787',
    });
    expect(summarizeRequest(purposeWith('1000000'))).toEqual({ amount: '1', shop: 'library.pablodrum.xyz' });
  });

  it.each([
    ['a purpose that is not a payment purpose', 'Book a visit'],
    ['a payment purpose with no amount', `ttt-pay/2 s=${SHOP} p=${PAYEE}`],
    ['a payment purpose with no shop', `ttt-pay/2 a=30000 p=${PAYEE}`],
    ['a decimal amount', purposeWith('0.03')],
    ['a negative amount', purposeWith('-1')],
    ['an empty amount', purposeWith('')],
    ['an amount that is not a safe integer', purposeWith('9007199254740993')],
    ['a shop that is not a web address', purposeWith('30000', 'notaurl')],
    ['a shop with a non-web scheme', purposeWith('30000', 'ftp://library.example')],
  ])('returns undefined for %s', (_name, text) => {
    expect(summarizeRequest(text)).toBeUndefined();
  });

  it('formats any safe integer amount as exact USDC, with no trailing zeros', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }), (units) => {
        const whole = BigInt(units) / BigInt(1_000_000);
        const fraction = (BigInt(units) % BigInt(1_000_000)).toString().padStart(6, '0').replace(/0+$/, '');
        const expected = fraction === '' ? whole.toString() : `${whole.toString()}.${fraction}`;
        return summarizeRequest(purposeWith(String(units)))?.amount === expected;
      }),
      { numRuns: 200 },
    );
  });

  it('never reads anything from a purpose without the payment prefix', () => {
    fc.assert(
      fc.property(
        fc.string().filter((s) => !s.startsWith('ttt-pay/')),
        (text) => summarizeRequest(text) === undefined,
      ),
      { numRuns: 200 },
    );
  });
});
