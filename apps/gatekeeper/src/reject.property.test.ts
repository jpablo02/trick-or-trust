import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { FAILURE_REASONS } from '@trick-or-trust/seal';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  BANNED_PATTERNS,
  CAUSE_CODES,
  FORBIDDEN_MESSAGE_CHARS,
  GATEKEEPER_CAUSES,
  MAX_MESSAGE_LENGTH,
  NO_LETTER,
  REASON_CODES,
  REJECTION_CODES,
  REJECTION_MESSAGES,
  bannedTermsIn,
  isRejectionCode,
  rejectionFor,
} from './reject.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const CONTENT_DIR = resolve(HERE, '..', 'content');

const NUM_RUNS = 200;

const allCauses: string[] = [...FAILURE_REASONS, ...GATEKEEPER_CAUSES];

function pageFiles(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? pageFiles(p) : p.endsWith('.md') ? [p] : [];
  });
}

describe('Feature: gatekeeper, Property 15: Rejections', () => {
  /** **Validates: Requirements 9.1, 9.2** */
  it('maps any value to a code of the closed list with its fixed message', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constantFrom(...allCauses),
          fc.string(),
          fc.constantFrom('__proto__', 'constructor', 'toString', 'hasOwnProperty'),
          fc.anything(),
        ),
        (cause) => {
          const r = rejectionFor(cause);
          expect(REJECTION_CODES).toContain(r.code);
          expect(r.message).toBe(REJECTION_MESSAGES[r.code]);
          expect(r.message.length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  /** **Validates: Requirements 9.2** */
  it('maps every Seal failure reason and every Gatekeeper cause, approval faults to approval_invalid', () => {
    for (const reason of FAILURE_REASONS) {
      expect(isRejectionCode(REASON_CODES[reason]), reason).toBe(true);
      if (!(GATEKEEPER_CAUSES as readonly string[]).includes(reason)) {
        expect(rejectionFor(reason).code).toBe(REASON_CODES[reason]);
      }
    }
    for (const cause of GATEKEEPER_CAUSES) {
      expect(rejectionFor(cause).code, cause).toBe(CAUSE_CODES[cause]);
      if (cause.startsWith('approval_')) expect(CAUSE_CODES[cause]).toBe('approval_invalid');
    }
    expect(rejectionFor('not a cause').code).toBe('internal');
    expect(rejectionFor(undefined).code).toBe('internal');
    expect(rejectionFor('__proto__').code).toBe('internal');
  });

  it('uses every code of the closed list for at least one cause', () => {
    const used = new Set([...Object.values(REASON_CODES), ...Object.values(CAUSE_CODES)]);
    for (const code of REJECTION_CODES) expect(used.has(code), code).toBe(true);
  });

  /** **Validates: Requirements 9.3** */
  it('answers a request without a presentation with the friendly no-letter message', () => {
    expect(rejectionFor('no_presentation')).toEqual(NO_LETTER);
    expect(NO_LETTER.message).toBe('Nice costume! This agent carries no letter from its owner.');
  });

  /** **Validates: Requirements 9.1, 9.4, 9.5, 9.6, 9.8** */
  it('keeps every message short, plain and free of banned words', () => {
    for (const code of REJECTION_CODES) {
      const m = REJECTION_MESSAGES[code];
      expect(m.length, code).toBeGreaterThan(0);
      expect(m.length, code).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
      expect(FORBIDDEN_MESSAGE_CHARS.test(m), code).toBe(false);
      expect(bannedTermsIn(m), code).toEqual([]);
      expect(m, code).not.toMatch(/did:|eyJ|0x[0-9a-f]{6}|\bat\s+\S+\.ts\b|Error:/i);
    }
  });

  /** **Validates: Requirements 9.6, 9.7** */
  it('never puts request text in a message: the result depends on the cause name only', () => {
    fc.assert(
      fc.property(fc.constantFrom(...allCauses), fc.string({ minLength: 1 }), (cause, text) => {
        const r = rejectionFor(cause);
        // The marker keeps random text from matching a fixed message by chance.
        const noise = `\u2603${text}`;
        expect(r.message).not.toContain(noise);
        expect(rejectionFor(cause)).toEqual(r);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  /**
   * Finding 9 exploration (live-run-findings, Property 12).
   * **Validates: Requirements 2.9**
   */
  it('Property 12: the revoked text is neutral (true for a person credential, a binding or a mandate)', () => {
    fc.assert(
      fc.property(fc.constantFrom('revoked' as const), (reason) => {
        const r = rejectionFor(reason);
        expect(r.code).toBe('revoked');
        expect(r.message.length).toBeLessThanOrEqual(MAX_MESSAGE_LENGTH);
        expect(FORBIDDEN_MESSAGE_CHARS.test(r.message)).toBe(false);
        expect(bannedTermsIn(r.message)).toEqual([]);
        // It must not say that only the agent was crossed off or revoked.
        expect(r.message).not.toMatch(/\b(?:crossed|took|struck)\b[^.]*\bthis agent\b[^.]*\b(?:off|out)\b/i);
        expect(r.message).not.toMatch(/\bthis agent\b[^.]*\boff the list\b/i);
      }),
      { numRuns: 1 },
    );
  });

  /** **Validates: Requirements 9.8** */
  it('detects every banned term and passes clean text', () => {
    const samples = [
      'a pact', 'possession', 'summoning', 'witchcraft', 'a curse', 'ritual', 'occult', 'demon', 'Satan',
      'the devil', 'sorcerer', 'a hex', 's\u00e9ance', 'necromancy', 'voodoo', 'exorcism',
      "Kiro's ghost", 'ghost mascot', 'green skin', 'flat head', 'neck bolts', 'Universal Frankenstein',
    ];
    for (const s of samples) expect(bannedTermsIn(s), s).not.toEqual([]);
    expect(BANNED_PATTERNS.length).toBeGreaterThan(0);
    for (const s of ['impact of a compact purse', 'Nice costume!', 'a treat from the ghost librarian', 'hexagon']) {
      expect(bannedTermsIn(s), s).toEqual([]);
    }
  });

  /** **Validates: Requirements 9.4, 9.5, 9.8** */
  it('finds no banned word or forbidden character name in any page text', () => {
    for (const file of pageFiles(CONTENT_DIR)) {
      expect(bannedTermsIn(readFileSync(file, 'utf8')), file).toEqual([]);
    }
  });
});
