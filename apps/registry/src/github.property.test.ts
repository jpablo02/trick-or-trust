import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { deriveVerifiedName, MAX_NAME_LENGTH } from './github.js';

// Feature: registry, Property 2: Verified name derivation
// **Validates: Requirements 2.3, 2.6**

const ws = fc.constantFrom('', ' ', '  ', '\t', '\n', ' \r\n ');
const text = fc.string({ maxLength: 40 });
const padded = fc.tuple(ws, text, ws).map(([a, b, c]) => a + b + c);
const nameArb = fc.oneof(fc.constant(null), padded);
const longArb = fc.integer({ min: MAX_NAME_LENGTH + 1, max: MAX_NAME_LENGTH + 50 }).map((n) => 'a'.repeat(n));

describe('Property 2: Verified name derivation', () => {
  it('returns the trimmed name if non-empty, else the trimmed login, else fails', () => {
    fc.assert(
      fc.property(nameArb, padded, (name, login) => {
        const result = deriveVerifiedName({ name, login });
        const n = name === null ? '' : name.trim();
        const l = login.trim();
        const expected = n !== '' ? n : l;
        if (expected === '') {
          expect(result).toEqual({ ok: false, error: 'empty_name' });
        } else {
          expect(result).toEqual({ ok: true, value: expected });
        }
      }),
      { numRuns: 200 },
    );
  });

  it('fails when both name and login are empty or whitespace', () => {
    fc.assert(
      fc.property(fc.oneof(fc.constant(null), ws), ws, (name, login) => {
        expect(deriveVerifiedName({ name, login })).toEqual({ ok: false, error: 'empty_name' });
      }),
      { numRuns: 100 },
    );
  });

  it('fails when the chosen result exceeds 256 characters', () => {
    fc.assert(
      fc.property(longArb, ws, fc.boolean(), (long, pad, viaName) => {
        const profile = viaName
          ? { name: pad + long + pad, login: 'ok' }
          : { name: null, login: pad + long + pad };
        expect(deriveVerifiedName(profile)).toEqual({ ok: false, error: 'name_too_long' });
      }),
      { numRuns: 100 },
    );
  });

  it('accepts names of exactly 256 characters', () => {
    fc.assert(
      fc.property(ws, (pad) => {
        const value = 'b'.repeat(MAX_NAME_LENGTH);
        expect(deriveVerifiedName({ name: pad + value + pad, login: 'x' })).toEqual({ ok: true, value });
      }),
      { numRuns: 100 },
    );
  });
});
