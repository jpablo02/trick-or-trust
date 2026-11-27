import { describe, expect, it } from 'vitest';
import {
  canonicalOrigin,
  checkDailyLimit,
  formatUsdc,
  isPaymentLimits,
  parseUsdc,
  spentInWindow,
  validateMandateLimits,
} from './payment.js';
import { MAX_PAYMENT_UNITS, SPEND_WINDOW_MS } from './types.js';

const PAYER = '0x1111111111111111111111111111111111111111';
const NB = 1_800_000_000_000;
const PAY = {
  action: 'x402.pay',
  counterparty: 'https://shop.example',
  maxAmountPerPayment: 50_000,
  maxAmountPerDay: 200_000,
  payerAddress: PAYER,
  notBefore: NB,
  notAfter: NB + 86_400_000,
};

describe('parseUsdc / formatUsdc', () => {
  it.each([
    ['0.000001', 1],
    ['0.05', 50_000],
    ['0.2', 200_000],
    ['1', 1_000_000],
    ['1000', 1_000_000_000],
    ['999.999999', 999_999_999],
    ['0.5', 500_000],
    ['0.500000', 500_000],
  ])('parses %s to %d', (text, units) => {
    expect(parseUsdc(text)).toBe(units);
  });

  it.each([
    '', ' ', '0', '0.0', '0.000000', '1000.000001', '1001', '0.0000001', '-1', '+1', '1e3', '.5', '5.', '1,5',
    ' 1', '1 ', '01', '00.5', '0x10', 'abc', '1.2.3', '99999999999', 'NaN', 'Infinity', '１',
  ])('rejects %j', (text) => {
    expect(parseUsdc(text)).toBeUndefined();
  });

  it('never throws on non-strings', () => {
    for (const v of [null, undefined, 1, {}, [], Symbol('x'), () => 1] as unknown[]) {
      expect(parseUsdc(v as string)).toBeUndefined();
    }
  });

  it.each([
    [1, '0.000001'],
    [50_000, '0.05'],
    [200_000, '0.2'],
    [1_000_000, '1'],
    [MAX_PAYMENT_UNITS, '1000'],
    [999_999_999, '999.999999'],
    [0, '0'],
  ])('formats %d as %s', (units, text) => {
    expect(formatUsdc(units)).toBe(text);
  });

  it('formats a value that is not a non-negative safe integer as the empty string', () => {
    for (const v of [-1, 1.5, Number.NaN, Infinity, 2 ** 53, '1', null, undefined] as unknown[]) {
      expect(formatUsdc(v as number)).toBe('');
    }
  });
});

describe('canonicalOrigin', () => {
  it('normalizes scheme, host case, default port, path, query and fragment', () => {
    expect(canonicalOrigin('HTTPS://Shop.Example:443/a/b?c=d#e')).toEqual({ ok: true, value: 'https://shop.example' });
    expect(canonicalOrigin('http://localhost:80/')).toEqual({ ok: true, value: 'http://localhost' });
    expect(canonicalOrigin('http://127.0.0.1:8402/pay')).toEqual({ ok: true, value: 'http://127.0.0.1:8402' });
    expect(canonicalOrigin('https://shop.example:8443')).toEqual({ ok: true, value: 'https://shop.example:8443' });
  });

  it.each([
    '',
    'shop.example',
    'ftp://shop.example',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://user@shop.example',
    'https://user:pw@shop.example',
    'https://@shop.example',
    'https://:@shop.example',
    'https://',
    'x'.repeat(3000),
  ])('rejects %j', (url) => {
    expect(canonicalOrigin(url)).toEqual({ ok: false, reason: 'invalid_input' });
  });

  it('never throws on non-strings', () => {
    for (const v of [null, undefined, 1, {}, []] as unknown[]) {
      expect(canonicalOrigin(v as string)).toEqual({ ok: false, reason: 'invalid_input' });
    }
  });
});

describe('spentInWindow', () => {
  const now = 10 * SPEND_WINDOW_MS;
  it('counts only entries of the mandate inside the window, boundary exclusive, future included', () => {
    const entries = [
      { at: now - SPEND_WINDOW_MS, amount: 1, mandateId: 'm' }, // exactly on the edge: outside
      { at: now - SPEND_WINDOW_MS + 1, amount: 10, mandateId: 'm' },
      { at: now, amount: 100, mandateId: 'm' },
      { at: now + 5000, amount: 1000, mandateId: 'm' },
      { at: now, amount: 99_999, mandateId: 'other' },
      { at: now, amount: 88_888, mandateId: null },
    ];
    expect(spentInWindow(entries, now, 'm')).toEqual({ ok: true, value: 1110 });
    expect(spentInWindow([], now, 'm')).toEqual({ ok: true, value: 0 });
  });

  it('fails with invalid_input on a malformed entry or arguments', () => {
    const bad = { ok: false, reason: 'invalid_input' };
    expect(spentInWindow([{ at: now, amount: -1, mandateId: 'm' }], now, 'm')).toEqual(bad);
    expect(spentInWindow([{ at: now, amount: 1.5, mandateId: 'm' }], now, 'm')).toEqual(bad);
    expect(spentInWindow([{ at: 'x', amount: 1, mandateId: 'm' } as never], now, 'm')).toEqual(bad);
    expect(spentInWindow([{ at: now, amount: 1, mandateId: 5 } as never], now, 'm')).toEqual(bad);
    expect(spentInWindow([{ at: now, amount: 1 } as never], now, 'm')).toEqual(bad);
    expect(spentInWindow([null as never], now, 'm')).toEqual(bad);
    expect(spentInWindow('x' as never, now, 'm')).toEqual(bad);
    expect(spentInWindow([], 1.5, 'm')).toEqual(bad);
    expect(spentInWindow([], now, 7 as never)).toEqual(bad);
    // a malformed entry for another mandate still fails closed
    expect(spentInWindow([{ at: now, amount: -1, mandateId: 'other' }], now, 'm')).toEqual(bad);
  });

  it('fails with invalid_input when the sum is not a safe integer', () => {
    const big = Number.MAX_SAFE_INTEGER;
    const entries = [
      { at: now, amount: big, mandateId: 'm' },
      { at: now, amount: 1, mandateId: 'm' },
    ];
    expect(spentInWindow(entries, now, 'm')).toEqual({ ok: false, reason: 'invalid_input' });
    expect(spentInWindow([entries[0]!], now, 'm')).toEqual({ ok: true, value: big });
  });
});

describe('checkDailyLimit', () => {
  it('accepts up to and including the limit, with the remainder', () => {
    expect(checkDailyLimit({ spent: 150_000, amount: 50_000, maxAmountPerDay: 200_000 })).toEqual({
      ok: true,
      value: { remaining: 0 },
    });
    expect(checkDailyLimit({ spent: 0, amount: 1, maxAmountPerDay: 200_000 })).toEqual({
      ok: true,
      value: { remaining: 199_999 },
    });
  });

  it('rejects one unit over with daily_limit_exceeded', () => {
    expect(checkDailyLimit({ spent: 150_000, amount: 50_001, maxAmountPerDay: 200_000 })).toEqual({
      ok: false,
      reason: 'daily_limit_exceeded',
    });
  });

  it('does not overflow near the safe-integer limit', () => {
    const max = Number.MAX_SAFE_INTEGER;
    expect(checkDailyLimit({ spent: max, amount: max, maxAmountPerDay: max })).toEqual({
      ok: false,
      reason: 'daily_limit_exceeded',
    });
    expect(checkDailyLimit({ spent: max - 1, amount: 1, maxAmountPerDay: max })).toEqual({
      ok: true,
      value: { remaining: 0 },
    });
  });

  it('rejects negative, fractional and non-number inputs with invalid_input', () => {
    const bad = { ok: false, reason: 'invalid_input' };
    expect(checkDailyLimit({ spent: -1, amount: 1, maxAmountPerDay: 5 })).toEqual(bad);
    expect(checkDailyLimit({ spent: 0, amount: 0.5, maxAmountPerDay: 5 })).toEqual(bad);
    expect(checkDailyLimit({ spent: 0, amount: Number.NaN, maxAmountPerDay: 5 })).toEqual(bad);
    expect(checkDailyLimit({ spent: '0', amount: 1, maxAmountPerDay: 5 } as never)).toEqual(bad);
    expect(checkDailyLimit(null as never)).toEqual(bad);
  });
});

describe('validateMandateLimits / isPaymentLimits', () => {
  it('accepts a valid payment mandate and returns an allow-list copy', () => {
    const out = validateMandateLimits({ ...PAY, extra: 'x' });
    expect(out).toEqual({ ok: true, value: PAY });
    expect(isPaymentLimits(PAY)).toBe(true);
  });

  it('accepts a valid action mandate', () => {
    const limits = { action: 'book', counterparty: 'clinic', maxDurationMinutes: 60, notBefore: NB, notAfter: NB + 1 };
    expect(validateMandateLimits(limits)).toEqual({ ok: true, value: limits });
    expect(isPaymentLimits(limits)).toBe(false);
  });

  it.each<[string, Record<string, unknown>]>([
    ['maxDurationMinutes present', { ...PAY, maxDurationMinutes: 60 }],
    ['non-canonical counterparty (path)', { ...PAY, counterparty: 'https://shop.example/' }],
    ['non-canonical counterparty (case)', { ...PAY, counterparty: 'https://Shop.example' }],
    ['user info', { ...PAY, counterparty: 'https://u@shop.example' }],
    ['per payment 0', { ...PAY, maxAmountPerPayment: 0 }],
    ['per payment too big', { ...PAY, maxAmountPerPayment: MAX_PAYMENT_UNITS + 1, maxAmountPerDay: MAX_PAYMENT_UNITS }],
    ['per day below per payment', { ...PAY, maxAmountPerDay: 49_999 }],
    ['per day too big', { ...PAY, maxAmountPerDay: MAX_PAYMENT_UNITS + 1 }],
    ['fractional amount', { ...PAY, maxAmountPerPayment: 1.5 }],
    ['short address', { ...PAY, payerAddress: '0x1234' }],
    ['no 0x', { ...PAY, payerAddress: PAYER.slice(2) }],
    ['non-hex address', { ...PAY, payerAddress: `0x${'g'.repeat(40)}` }],
    ['empty window', { ...PAY, notAfter: PAY.notBefore }],
    ['missing payer', { ...PAY, payerAddress: undefined }],
  ])('rejects a payment mandate: %s', (_label, limits) => {
    expect(validateMandateLimits(limits)).toEqual({ ok: false, reason: 'invalid_limits' });
    expect(isPaymentLimits(limits)).toBe(false);
  });

  it('rejects an action mandate with a payment field', () => {
    const limits = { action: 'book', counterparty: 'clinic', maxDurationMinutes: 60, notBefore: NB, notAfter: NB + 1 };
    for (const extra of [{ maxAmountPerPayment: 1 }, { maxAmountPerDay: 1 }, { payerAddress: PAYER }]) {
      expect(validateMandateLimits({ ...limits, ...extra })).toEqual({ ok: false, reason: 'invalid_limits' });
    }
  });

  it('rejects non-records', () => {
    for (const v of [null, undefined, 1, 'x', [], () => 1] as unknown[]) {
      expect(validateMandateLimits(v)).toEqual({ ok: false, reason: 'invalid_limits' });
      expect(isPaymentLimits(v)).toBe(false);
    }
  });
});
