import { describe, expect, it } from 'vitest';
import { firstFailure } from './precedence.js';
import {
  MAX_INPUT_BYTES,
  isBoundedString,
  isInstant,
  isInteger,
  isIntegerInRange,
  isWithinSizeLimit,
} from './validate.js';

describe('validate', () => {
  it('bounded strings accept 1..256 characters only', () => {
    expect(isBoundedString('a')).toBe(true);
    expect(isBoundedString('a'.repeat(256))).toBe(true);
    expect(isBoundedString('')).toBe(false);
    expect(isBoundedString('a'.repeat(257))).toBe(false);
    expect(isBoundedString(null)).toBe(false);
    expect(isBoundedString(1)).toBe(false);
  });

  it('integers and instants reject fractions, NaN and non-numbers', () => {
    expect(isInteger(3)).toBe(true);
    expect(isInteger(1.5)).toBe(false);
    expect(isInteger(Number.NaN)).toBe(false);
    expect(isInteger('3')).toBe(false);
    expect(isIntegerInRange(1440, 1, 1440)).toBe(true);
    expect(isIntegerInRange(1441, 1, 1440)).toBe(false);
    expect(isInstant(0)).toBe(true);
    expect(isInstant(-1)).toBe(false);
    expect(isInstant(Infinity)).toBe(false);
  });

  it('size limit is 64 KiB', () => {
    expect(isWithinSizeLimit('a'.repeat(MAX_INPUT_BYTES))).toBe(true);
    expect(isWithinSizeLimit('a'.repeat(MAX_INPUT_BYTES + 1))).toBe(false);
    expect(isWithinSizeLimit({ nested: ['a'.repeat(MAX_INPUT_BYTES + 1)] })).toBe(false);
    expect(isWithinSizeLimit('é'.repeat(MAX_INPUT_BYTES / 2 + 1))).toBe(false);
  });

  it('size limit treats cyclic input as oversized', () => {
    const a: Record<string, unknown> = {};
    a.self = a;
    expect(isWithinSizeLimit(a)).toBe(false);
  });
});

describe('firstFailure', () => {
  const order = ['invalid_input', 'invalid_signature', 'expired'] as const;

  it('returns the earliest failing reason in order', () => {
    expect(firstFailure({ expired: false, invalid_signature: false }, order)).toBe('invalid_signature');
  });

  it('returns undefined when all pass and ignores missing entries', () => {
    expect(firstFailure({ expired: true }, order)).toBeUndefined();
  });

  it('evaluates thunks lazily and stops at the first failure', () => {
    let called = false;
    const reason = firstFailure(
      {
        invalid_input: () => false,
        expired: () => {
          called = true;
          return false;
        },
      },
      order,
    );
    expect(reason).toBe('invalid_input');
    expect(called).toBe(false);
  });
});
