import fc from 'fast-check';
import { describe, it } from 'vitest';
import { DENY_CODES, DENY_REASON_MAX_LENGTH, RETRY_HINT, denyReason } from './deny.js';

// Feature: guard, Property 34: Deny reasons are short, plain sentences
// **Validates: Requirements 19.4**

const codeArb = fc.constantFrom(...DENY_CODES);

const nameArb = fc.oneof(
  fc.string({ maxLength: 80 }),
  fc.stringMatching(/^[A-Z][A-Z0-9_]{0,60}$/),
  fc.constantFrom(
    'TTT_RELAY_ORIGIN',
    'session_id',
    'C:\\Users\\me\\secret.env',
    '/home/me/.ssh/id_rsa',
    '    at Object.<anonymous> (/app/guard.js:10:5)',
    'TypeError',
    'RangeError: bad',
    'ENOENT',
    'node:internal/modules/cjs/loader',
  ),
);
const namesArb = fc.option(fc.array(nameArb, { maxLength: 12 }), { nil: undefined });

const PATH = /[\\/]|node:/;
const STACK = /\bat\s+\S+.*\(|\n|:\d+:\d+/;
const EXCEPTION = /\b[A-Za-z]*(Error|Exception)\b/;

describe('Property 34: Deny reasons are short, plain sentences', () => {
  it('is short, one line, ends as a sentence, and has no path, stack trace or exception name', () => {
    fc.assert(
      fc.property(codeArb, namesArb, (code, names) => {
        const text = denyReason(code, names);
        return (
          text.length > 0 &&
          text.length <= DENY_REASON_MAX_LENGTH &&
          text.startsWith('Denied') &&
          text.includes(RETRY_HINT) &&
          !text.includes('Ask again') &&
          text.endsWith('.') &&
          !/[?!]/.test(text) &&
          !PATH.test(text) &&
          !STACK.test(text) &&
          !EXCEPTION.test(text)
        );
      }),
      { numRuns: 300 },
    );
  });
});
