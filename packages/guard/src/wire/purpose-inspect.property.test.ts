import fc from 'fast-check';
import { describe, it } from 'vitest';
import {
  SHORTENED_MARKER,
  collapseRepeatedPurpose,
  displayPurpose,
  escapeHidden,
  inspectPurpose,
} from './purpose-inspect.js';

const RUNS = { numRuns: 100 };

const pieces = fc.oneof(
  fc.string({ unit: 'binary', maxLength: 8 }),
  fc.constantFrom(
    SHORTENED_MARKER,
    ' … ',
    '…',
    '\u202e',
    '\ufeff',
    '\u200b',
    '\u{e0041}',
    '\ud800',
    '\udc00',
    '<U+202E>',
    '<U+FEFF>',
    '<U+E0041>',
    '<U+202>',
    '<U+1234567>',
    '<u+202e>',
    ': ',
  ),
);
const anyString = fc.array(pieces, { maxLength: 8 }).map((p) => p.join(''));

// Independent oracles (written differently from the implementation).
const hasCf = (s: string) => /\p{Cf}/u.test(s);
const hasEscapeText = (s: string) => /<U\+[0-9A-F]{4,6}>/.test(s);

describe('purpose-inspect properties', () => {
  // Feature: wallet-approval-flow-ux, Property 6: Inspector classification is exact and total
  // **Validates: Requirements 1.5, 6.8, 6.10, 7.4, 7.5, 7.8, 16.2**
  it('Property 6: Inspector classification is exact and total', () => {
    fc.assert(
      fc.property(anyString, (s) => {
        const r = inspectPurpose(s);
        return (
          r.shortened === s.includes(SHORTENED_MARKER) &&
          r.hiddenFound === (hasCf(s) || hasEscapeText(s))
        );
      }),
      RUNS,
    );
  });

  // Feature: wallet-approval-flow-ux, Property 7: Display text is safe and collapses the old repeated form
  // **Validates: Requirements 1.5, 6.8, 6.10, 7.4, 7.5, 7.8, 16.2**
  it('Property 7: Display text is safe and collapses the old repeated form', () => {
    fc.assert(
      fc.property(anyString, (s) => !hasCf(displayPurpose(s)) && escapeHidden(escapeHidden(s)) === escapeHidden(s)),
      RUNS,
    );

    const noSep = anyString.filter((x) => x.length > 0 && !x.includes(': '));
    fc.assert(
      fc.property(noSep, (x) => collapseRepeatedPurpose(`${x}: ${x}`) === x),
      RUNS,
    );

    fc.assert(
      fc.property(noSep, anyString, (x, y) => {
        fc.pre(y !== x);
        const s = `${x}: ${y}`;
        return collapseRepeatedPurpose(s) === s;
      }),
      RUNS,
    );
  });
});
