import fc from 'fast-check';
import { describe, it } from 'vitest';
import { buildPurpose, cleanAtoms, PURPOSE_MAX_LENGTH } from './purpose.js';
import {
  SHORTENED_MARKER,
  escapeHidden,
  hiddenEscape,
  inspectPurpose,
  stripControls,
} from '../wire/purpose-inspect.js';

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
          // A shortened Purpose keeps at least 147 units of the start.
          purpose.startsWith(tool.slice(0, 140))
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

// ---------------------------------------------------------------------------
// wallet-approval-flow-ux: Properties 1 to 5 of buildPurpose
// ---------------------------------------------------------------------------

const RUNS = { numRuns: 100 };
const CF = /\p{Cf}/u;
const FALLBACK = 'unknown tool';

const piece = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom('a', 'b', 'Z', '0', '/', '.', '-', ' ', 'é') },
  { weight: 3, arbitrary: fc.constantFrom('\u{1F383}', '\u{1F47B}', '\u{1D54F}') }, // astral
  { weight: 2, arbitrary: fc.constantFrom('\u202E', '\u202D', '\u2066', '\u2069') }, // bidi
  { weight: 2, arbitrary: fc.constantFrom('\u200B', '\u200D', '\u2060') }, // zero-width
  { weight: 1, arbitrary: fc.constant('\uFEFF') }, // BOM
  { weight: 2, arbitrary: fc.constantFrom('\u{E0001}', '\u{E0041}', '\u{E007F}') }, // tags
  { weight: 1, arbitrary: fc.constant(SHORTENED_MARKER) }, // literal marker
  { weight: 1, arbitrary: fc.constant('<U+202E>') }, // literal escape text
  { weight: 1, arbitrary: fc.constantFrom('\uD800', '\uDBFF', '\uDC00', '\uDFFF') }, // lone surrogates
  { weight: 1, arbitrary: fc.constantFrom('\n', '\r', '\t', '\u0000', '\u007f', '\u2028') }, // controls
);
const astralOnly = fc.constantFrom('\u{1F383}', '\u{1F47B}', 'x');

const textArb = (min: number, max: number) =>
  fc.oneof(
    fc.array(piece, { minLength: min, maxLength: max }),
    fc.array(astralOnly, { minLength: min, maxLength: max }),
  ).map((parts) => parts.join(''));

// Mixed lengths so that both short and long results occur, and tool names of 256 units or more.
const anyText = fc.oneof(textArb(0, 30), textArb(0, 400), textArb(260, 400));

const clean = (s: string): string => escapeHidden(stripControls(s)).trim();
const model = (tool: string, target: string): string => {
  const t = clean(tool) || FALLBACK;
  const d = clean(target);
  return d === '' || d === t ? t : `${t}: ${d}`;
};
const modelAtoms = (tool: string, target: string): string[] => {
  const ta = cleanAtoms(tool);
  const t = ta.length > 0 ? ta : [...FALLBACK];
  const d = cleanAtoms(target);
  return d.length === 0 || d.join('') === t.join('') ? t : [...t, ':', ' ', ...d];
};
const hasLoneSurrogate = (s: string): boolean => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

describe('wallet-approval-flow-ux: buildPurpose', () => {
  // Feature: wallet-approval-flow-ux, Property 1: Purpose is well formed
  // **Validates: Requirements 6.2, 7.1, 7.2, 7.3**
  it('Property 1: is 1 to 256 units with no control character and no Hidden_Character', () => {
    fc.assert(
      fc.property(anyText, anyText, (tool, target) => {
        const p = buildPurpose(tool, target);
        return p.length >= 1 && p.length <= PURPOSE_MAX_LENGTH && !CONTROL.test(p) && !CF.test(p);
      }),
      RUNS,
    );
  });

  // Feature: wallet-approval-flow-ux, Property 2: A short purpose is returned complete
  // **Validates: Requirements 6.1, 6.10**
  it('Property 2: a short purpose is the cleaned text, complete', () => {
    fc.assert(
      fc.property(textArb(0, 40), textArb(0, 40), (tool, target) => {
        const expected = model(tool, target);
        fc.pre(expected.length <= PURPOSE_MAX_LENGTH);
        const p = buildPurpose(tool, target);
        return p === expected && (!p.includes(SHORTENED_MARKER) || expected.includes(SHORTENED_MARKER));
      }),
      RUNS,
    );
  });

  // Feature: wallet-approval-flow-ux, Property 3: A long purpose shows its start and its end
  // **Validates: Requirements 6.2, 6.3, 6.4, 6.5, 6.6, 6.7**
  it('Property 3: a long purpose is head + marker + tail cut on whole atoms', () => {
    fc.assert(
      fc.property(textArb(0, 400), textArb(150, 500), (tool, target) => {
        const cleaned = model(tool, target);
        fc.pre(cleaned.length > PURPOSE_MAX_LENGTH);
        const p = buildPurpose(tool, target);
        if (p.length > PURPOSE_MAX_LENGTH || p.endsWith(SHORTENED_MARKER)) return false;
        // Atom boundaries of the cleaned text, from the start.
        const bounds = new Set<number>([0]);
        let at = 0;
        for (const a of modelAtoms(tool, target)) {
          at += a.length;
          bounds.add(at);
        }
        for (const h of bounds) {
          const t = p.length - SHORTENED_MARKER.length - h;
          if (t < 64 || h < 1 || !bounds.has(cleaned.length - t)) continue;
          if (p !== cleaned.slice(0, h) + SHORTENED_MARKER + cleaned.slice(cleaned.length - t)) continue;
          // A cut never leaves half of a surrogate pair that the input did not already have.
          const headEnd = cleaned.slice(0, h);
          const tailStart = cleaned.slice(cleaned.length - t);
          const splitPair =
            (/[\uD800-\uDBFF]$/.test(headEnd) && /^[\uDC00-\uDFFF]/.test(cleaned.slice(h))) ||
            (/^[\uDC00-\uDFFF]/.test(tailStart) && /[\uD800-\uDBFF]$/.test(cleaned.slice(0, cleaned.length - t)));
          return !splitPair;
        }
        return false;
      }),
      RUNS,
    );
  });

  // Feature: wallet-approval-flow-ux, Property 3: A long purpose shows its start and its end
  // **Validates: Requirements 6.2, 6.6, 6.7**
  it('Property 3: no lone surrogate appears at a cut of well-formed input', () => {
    const wellFormed = fc.array(astralOnly, { minLength: 150, maxLength: 400 }).map((a) => a.join(''));
    fc.assert(
      fc.property(wellFormed, wellFormed, (tool, target) => {
        const p = buildPurpose(tool, target);
        return p.length <= PURPOSE_MAX_LENGTH && !hasLoneSurrogate(p);
      }),
      RUNS,
    );
  });

  // Feature: wallet-approval-flow-ux, Property 4: A hidden character is never silent
  // **Validates: Requirements 7.1, 7.4, 7.10**
  it('Property 4: a hidden character is escaped, reported, and gates approval', () => {
    const hidden = fc.constantFrom('\u202E', '\u200B', '\uFEFF', '\u{E0041}', '\u2066');
    fc.assert(
      fc.property(anyText, anyText, hidden, fc.boolean(), (tool, target, h, inTool) => {
        const t = inTool ? tool + h : tool;
        const d = inTool ? target : target + h;
        const p = buildPurpose(t, d);
        if (CF.test(p)) return false;
        const info = inspectPurpose(p);
        const needsAck = info.hiddenFound || info.shortened;
        if (model(t, d).length > PURPOSE_MAX_LENGTH) return info.shortened && needsAck;
        const all = [...t, ...d].filter((c) => CF.test(c));
        return all.every((c) => p.includes(hiddenEscape(c))) && info.hiddenFound && needsAck;
      }),
      RUNS,
    );
  });

  // Feature: wallet-approval-flow-ux, Property 5: Equal cleaned tool and target give the text once
  // **Validates: Requirements 6.13, 6.14, 12.6, 16.2, 16.18**
  it('Property 5: equal cleaned tool and target give the text once', () => {
    fc.assert(
      fc.property(textArb(1, 400), (raw) => {
        const t = clean(raw);
        fc.pre(t !== '');
        const a = `\n \u0000${t}\t\u007f `;
        const b = `\r${t} \u2028`;
        const p = buildPurpose(a, b);
        return p === buildPurpose(t, '') && (t.length > PURPOSE_MAX_LENGTH || p !== `${t}: ${t}`);
      }),
      RUNS,
    );
  });

  // Feature: wallet-approval-flow-ux, Property 5: Equal cleaned tool and target give the text once
  // **Validates: Requirements 6.13, 6.14**
  it('Property 5: different short texts give "tool: target"', () => {
    fc.assert(
      fc.property(textArb(1, 40), textArb(1, 40), (x, y) => {
        const t = clean(x);
        const d = clean(y);
        fc.pre(t !== '' && d !== '' && t !== d && t.length + d.length + 2 <= PURPOSE_MAX_LENGTH);
        return buildPurpose(x, y) === `${t}: ${d}`;
      }),
      RUNS,
    );
  });
});
