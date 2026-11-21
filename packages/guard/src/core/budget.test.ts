import { describe, expect, it } from 'vitest';
import { pollDeadline, timeBudgetSeconds } from './budget.js';

const T0 = 1_000_000;

describe('timeBudgetSeconds', () => {
  it('is 280 at the start', () => {
    expect(timeBudgetSeconds(T0, T0)).toBe(280);
  });

  it('falls one second per elapsed second', () => {
    expect(timeBudgetSeconds(T0, T0 + 100_000)).toBe(180);
    expect(timeBudgetSeconds(T0, T0 + 1_500)).toBe(278.5);
  });

  it('is 10 at 270 seconds elapsed', () => {
    expect(timeBudgetSeconds(T0, T0 + 270_000)).toBe(10);
  });

  it('is under 10 after 270 seconds', () => {
    expect(timeBudgetSeconds(T0, T0 + 270_001)).toBeLessThan(10);
  });

  it('never exceeds 280, even if the clock went backwards', () => {
    expect(timeBudgetSeconds(T0, T0 - 5_000)).toBe(280);
  });

  it('never goes below 0', () => {
    expect(timeBudgetSeconds(T0, T0 + 400_000)).toBe(0);
  });
});

describe('pollDeadline', () => {
  it('uses expiresAt when it comes first', () => {
    expect(pollDeadline(T0, T0 + 60_000)).toBe(T0 + 60_000);
  });

  it('caps at startedAt + 280000', () => {
    expect(pollDeadline(T0, T0 + 500_000)).toBe(T0 + 280_000);
  });

  it('returns the shared value when both are equal', () => {
    expect(pollDeadline(T0, T0 + 280_000)).toBe(T0 + 280_000);
  });
});
