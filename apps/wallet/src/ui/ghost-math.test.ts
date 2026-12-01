import { describe, expect, it } from 'vitest';
import { barStep, clampEye } from './ghost-math.js';

describe('clampEye (Requirement 1.5)', () => {
  it('keeps an offset that is already inside the limit', () => {
    expect(clampEye(1, -2)).toEqual({ x: 1, y: -2 });
  });

  it('keeps the exact limit as it is', () => {
    expect(clampEye(3.2, 0)).toEqual({ x: 3.2, y: 0 });
  });

  it('scales an offset beyond the limit to length 3.2 and keeps its direction', () => {
    const { x, y } = clampEye(3, 4);
    expect(Math.hypot(x, y)).toBeCloseTo(3.2, 10);
    expect(x).toBeCloseTo(1.92, 10);
    expect(y).toBeCloseTo(2.56, 10);
  });

  it('clamps along a single axis', () => {
    expect(clampEye(-10, 0)).toEqual({ x: -3.2, y: 0 });
  });

  it('returns the origin for no movement', () => {
    expect(clampEye(0, 0)).toEqual({ x: 0, y: 0 });
  });

  it('uses a custom limit when given one', () => {
    expect(clampEye(10, 0, 2)).toEqual({ x: 2, y: 0 });
  });

  it('returns the origin for a non-finite offset', () => {
    expect(clampEye(Number.NaN, 1)).toEqual({ x: 0, y: 0 });
    expect(clampEye(1, Number.POSITIVE_INFINITY)).toEqual({ x: 0, y: 0 });
  });
});

describe('barStep (Requirements 2.4, 2.9)', () => {
  it('is full (20) at the start of the lifetime', () => {
    expect(barStep(100, 100)).toBe(20);
  });

  it('is empty (0) when no time remains', () => {
    expect(barStep(0, 100)).toBe(0);
  });

  it('is half full at half of the lifetime', () => {
    expect(barStep(50, 100)).toBe(10);
  });

  it('rounds to the nearest 5% step', () => {
    expect(barStep(33, 100)).toBe(7);
    expect(barStep(20, 100)).toBe(4);
  });

  it('is 0 when the total lifetime is not positive', () => {
    expect(barStep(50, 0)).toBe(0);
    expect(barStep(50, -5)).toBe(0);
  });

  it('clamps remaining time beyond the lifetime and below zero', () => {
    expect(barStep(1000, 100)).toBe(20);
    expect(barStep(-5, 100)).toBe(0);
  });

  it('returns 0 for a NaN remaining time', () => {
    expect(barStep(Number.NaN, 100)).toBe(0);
  });

  it('always returns an integer from 0 to 20', () => {
    for (const remaining of [0, 1, 7, 49, 51, 99, 100]) {
      const step = barStep(remaining, 100);
      expect(Number.isInteger(step)).toBe(true);
      expect(step).toBeGreaterThanOrEqual(0);
      expect(step).toBeLessThanOrEqual(20);
    }
  });
});
