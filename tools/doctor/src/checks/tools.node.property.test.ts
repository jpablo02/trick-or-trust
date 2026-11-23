import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isNodeMajorAtLeast } from './tools.js';

describe('isNodeMajorAtLeast property', () => {
  // Feature: doctor-command, Property 21: Node major version comparison
  it('matches numeric major comparison', () => {
    // **Validates: Requirements 3.1**
    fc.assert(
      fc.property(fc.nat(99), fc.nat(99), fc.nat(99), (a, b, c) => {
        expect(isNodeMajorAtLeast(`${a}.${b}.${c}`)).toBe(a >= 22);
      }),
      { numRuns: 100 },
    );
  });
});
