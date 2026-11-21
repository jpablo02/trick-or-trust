import fc from 'fast-check';
import { describe, it } from 'vitest';
import { buildPurpose, PURPOSE_MAX_LENGTH } from './purpose.js';

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

// Tool names without control characters or edge whitespace, so "the full tool name" is unambiguous.
const nameChar = fc.constantFrom(
  ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.:-/ ñé'.split(''),
);
const toolNameArb = fc
  .oneof(
    fc.array(nameChar, { minLength: 1, maxLength: 256 }),
    fc.array(nameChar, { minLength: 250, maxLength: 256 }),
  )
  .map((chars) => chars.join(''))
  .filter((s) => s.trim() === s && s.length >= 1);

// Targets with long, multi-line and control-character content.
const targetArb = fc.oneof(
  fc.string({ maxLength: 600, unit: 'binary' }),
  fc.string({ maxLength: 600, unit: 'grapheme' }),
  fc.string({ minLength: 200, maxLength: 600 }).map((s) => `${s}\n\r\t\u0000\u007f\u2028\u2029`),
  fc.constant(''),
);

describe('Property 29: Purpose is bounded and starts with the tool name', () => {
  // Feature: guard, Property 29
  // **Validates: Requirements 10.1, 10.7**
  it('is 1 to 256 characters, has no control characters and begins with the tool name', () => {
    fc.assert(
      fc.property(toolNameArb, targetArb, (tool, target) => {
        const purpose = buildPurpose(tool, target);
        return (
          purpose.length >= 1 &&
          purpose.length <= PURPOSE_MAX_LENGTH &&
          !CONTROL.test(purpose) &&
          purpose.startsWith(tool)
        );
      }),
      { numRuns: 200 },
    );
  });

  // Feature: guard, Property 29
  // **Validates: Requirements 10.1, 10.7**
  it('stays bounded and clean for any tool name, including control characters and over-long names', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 600, unit: 'binary' }),
        targetArb,
        (tool, target) => {
          const purpose = buildPurpose(tool, target);
          return (
            purpose.length >= 1 && purpose.length <= PURPOSE_MAX_LENGTH && !CONTROL.test(purpose)
          );
        },
      ),
      { numRuns: 200 },
    );
  });
});
