import { FAILURE_REASONS } from '@trick-or-trust/seal';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  CAUSE_CODES,
  GATEKEEPER_CAUSES,
  REASON_CODES,
  REJECTION_CODES,
  REJECTION_MESSAGES,
  rejectionFor,
  type RejectionCode,
} from './reject.js';

/**
 * Finding 9 preservation (live-run-findings, Property 13).
 * The texts below were recorded from the unfixed code. Only `revoked` may change.
 */
const ORIGINAL_MESSAGES: Readonly<Record<Exclude<RejectionCode, 'revoked'>, string>> = {
  no_letter: 'Nice costume! This agent carries no letter from its owner.',
  bad_message: 'The letter is smudged. The ghost librarian cannot read it.',
  challenge_unknown: 'That claim tag is old or was never ours. Ask the desk for a new one.',
  challenge_used: 'That claim tag was already stamped. Ask the desk for a new one.',
  bad_signature: 'A stitch in this letter does not hold.',
  wrong_key: 'Nice mask! The signature on this letter is not the agent\u2019s own.',
  expired: 'This letter has gone stale. Ask the owner for a fresh one.',
  revocation_unavailable:
    'The ghost librarian cannot check the owner\u2019s list right now, so the door stays shut.',
  chain_broken: 'These letters do not belong together.',
  wrong_audience: 'This letter was written for another library.',
  wrong_shop: 'This letter names another shop.',
  wrong_payer: 'Nice mask! The purse is not the one named in the letter.',
  wrong_network: 'This library takes only test coins on the lab\u2019s test network.',
  wrong_asset: 'This library takes only test coins on the lab\u2019s test network.',
  price_mismatch: 'The price tag and the coin do not match.',
  payload_unreadable: 'The price tag and the coin do not match.',
  amount_exceeded: 'The letter does not stretch this far. A signed note from the owner would.',
  daily_limit_exceeded: 'The day\u2019s purse is empty. A signed note from the owner would help.',
  outside_dates: 'This letter is not valid today.',
  approval_invalid: 'The owner\u2019s note does not match this purchase.',
  store_unavailable: 'The lab\u2019s books are closed for now.',
  internal: 'Something in the lab sparked. The door stays shut.',
};

const OTHER_CODES = REJECTION_CODES.filter((c): c is Exclude<RejectionCode, 'revoked'> => c !== 'revoked');
const allCauses: string[] = [...FAILURE_REASONS, ...GATEKEEPER_CAUSES];

describe('Feature: live-run-findings, Property 13: Other rejections keep their text and code', () => {
  /** **Validates: Requirements 3.9** */
  it('keeps the closed code list and the recorded text of every code other than revoked', () => {
    expect([...REJECTION_CODES].sort()).toEqual([...OTHER_CODES, 'revoked'].sort());
    fc.assert(
      fc.property(fc.constantFrom(...OTHER_CODES), (code) => {
        expect(REJECTION_MESSAGES[code]).toBe(ORIGINAL_MESSAGES[code]);
      }),
      { numRuns: 100 },
    );
  });

  /** **Validates: Requirements 3.9** */
  it('maps every cause other than a revoked one to the same code and text', () => {
    fc.assert(
      fc.property(fc.constantFrom(...allCauses), (cause) => {
        const r = rejectionFor(cause);
        const expectedCode = (GATEKEEPER_CAUSES as readonly string[]).includes(cause)
          ? CAUSE_CODES[cause as keyof typeof CAUSE_CODES]
          : REASON_CODES[cause as keyof typeof REASON_CODES];
        expect(r.code).toBe(expectedCode);
        if (r.code !== 'revoked') expect(r.message).toBe(ORIGINAL_MESSAGES[r.code]);
      }),
      { numRuns: 100 },
    );
  });

  /** **Validates: Requirements 3.9** */
  it('keeps the revoked code and its reason mapping', () => {
    expect(REASON_CODES.revoked).toBe('revoked');
    expect(rejectionFor('revoked').code).toBe('revoked');
    expect(REJECTION_CODES).toContain('revoked');
  });

  /** **Validates: Requirements 3.9** */
  it('never holds a key, a limit or a request value in any text', () => {
    fc.assert(
      fc.property(fc.constantFrom(...REJECTION_CODES), (code) => {
        const m = REJECTION_MESSAGES[code];
        expect(m).not.toMatch(/did:|eyJ|0x[0-9a-f]{6}|\d/i);
      }),
      { numRuns: 100 },
    );
  });
});
