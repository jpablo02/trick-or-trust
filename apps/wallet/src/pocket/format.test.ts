import { describe, expect, it } from 'vitest';
import {
  basescanTxUrl,
  budgetPercent,
  formatUsdcCents,
  purchaseTime,
  shortAddress,
  signedUsdc,
} from './format.js';

const WORDS = { today: 'today', yesterday: 'yesterday' } as const;

describe('formatUsdcCents', () => {
  it('shows two decimals and cuts the rest, never rounding up', () => {
    expect(formatUsdcCents(19_848_000)).toBe('19.84');
    expect(formatUsdcCents(19_999_999)).toBe('19.99');
    expect(formatUsdcCents(1_000_000)).toBe('1.00');
    expect(formatUsdcCents(0)).toBe('0.00');
    expect(formatUsdcCents(9_999)).toBe('0.00');
  });

  it('refuses a value that is not a non-negative safe integer', () => {
    expect(formatUsdcCents(-1)).toBe('');
    expect(formatUsdcCents(1.5)).toBe('');
    expect(formatUsdcCents(Number.NaN)).toBe('');
  });
});

describe('signedUsdc', () => {
  it('puts a Unicode minus in front of the amount, without trailing zeros', () => {
    expect(signedUsdc(1_000)).toBe('\u22120.001');
    expect(signedUsdc(1_000_000)).toBe('\u22121');
  });
});

describe('shortAddress', () => {
  it('keeps the first six and the last four characters', () => {
    expect(shortAddress('0x3177aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa3d9b')).toBe('0x3177\u20263d9b');
  });
});

describe('basescanTxUrl', () => {
  it('points at the Base Sepolia transaction page', () => {
    const hash = `0x${'ab'.repeat(32)}`;
    expect(basescanTxUrl(hash)).toBe(`https://sepolia.basescan.org/tx/${hash}`);
  });
});

describe('budgetPercent', () => {
  it('is the share of the daily maximum that is spent', () => {
    expect(budgetPercent(50_000, 200_000)).toBe(25);
    expect(budgetPercent(0, 200_000)).toBe(0);
  });

  it('is capped at 100 when more than the maximum is seen', () => {
    expect(budgetPercent(300_000, 200_000)).toBe(100);
  });

  it('is undefined when the budget or the spent amount is not known', () => {
    expect(budgetPercent(1, 0)).toBeUndefined();
    expect(budgetPercent(-1, 10)).toBeUndefined();
    expect(budgetPercent(Number.NaN, 10)).toBeUndefined();
  });
});

describe('purchaseTime', () => {
  const now = new Date(2026, 11, 3, 15, 30).getTime();

  it('says "today" and the clock time for a purchase earlier the same day', () => {
    const at = new Date(2026, 11, 3, 10, 27).getTime();
    expect(purchaseTime(at, now, WORDS)).toBe('today 10:27');
  });

  it('says "yesterday" and the clock time for the day before', () => {
    const at = new Date(2026, 11, 2, 9, 5).getTime();
    expect(purchaseTime(at, now, WORDS)).toBe('yesterday 09:05');
  });

  it('gives the day and month for anything older', () => {
    const at = new Date(2026, 10, 28, 23, 59).getTime();
    expect(purchaseTime(at, now, WORDS)).toBe('28 Nov 23:59');
  });

  it('compares calendar days: 00:30 today is "today" at 15:30, not "yesterday"', () => {
    const justAfterMidnight = new Date(2026, 11, 3, 0, 30).getTime();
    expect(purchaseTime(justAfterMidnight, now, WORDS)).toBe('today 00:30');
  });
});
