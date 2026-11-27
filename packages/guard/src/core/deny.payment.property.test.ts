import { FAILURE_REASONS, type FailureReason } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { denyCodeForSealFailure } from './deny.js';

// Feature: agent-payments, Property 13b: the five payment failure reasons map to response_rejected
// **Validates: Requirements 5.4**
const NEW_REASONS: readonly FailureReason[] = [
  'amount_exceeded',
  'network_not_allowed',
  'asset_not_allowed',
  'payer_not_allowed',
  'daily_limit_exceeded',
];
// The mapping before this change, written out independently of deny.ts.
const OLD_RESPONSE: Readonly<Record<string, string>> = {
  invalid_signature: 'signature_mismatch',
  expired: 'response_expired',
  nonce_mismatch: 'response_mismatch',
  challenge_mismatch: 'response_mismatch',
  nonce_reused: 'response_mismatch',
  audience_mismatch: 'response_mismatch',
  verification_error: 'internal_error',
};
const OLD_BINDING: Readonly<Record<string, string>> = {
  revocation_unavailable: 'revocation_unreadable',
  invalid_revocation_list: 'revocation_unreadable',
  verification_error: 'binding_unverifiable',
};
describe('denyCodeForSealFailure with payment reasons', () => {
  it('knows the five new reasons', () => {
    for (const r of NEW_REASONS) expect(FAILURE_REASONS).toContain(r);
  });
  it('maps each new reason to response_rejected in the response context and binding_invalid in the binding context', () => {
    for (const r of NEW_REASONS) {
      expect(denyCodeForSealFailure(r)).toBe('response_rejected');
      expect(denyCodeForSealFailure(r, 'response')).toBe('response_rejected');
      expect(denyCodeForSealFailure(r, 'binding')).toBe('binding_invalid');
    }
  });
  it('leaves every old reason mapped as before', () => {
    const old = FAILURE_REASONS.filter((r) => !NEW_REASONS.includes(r));
    fc.assert(
      fc.property(fc.constantFrom(...old), (r) => {
        const resp = OLD_RESPONSE[r] ?? 'response_rejected';
        const bind = OLD_BINDING[r] ?? 'binding_invalid';
        return denyCodeForSealFailure(r, 'response') === resp && denyCodeForSealFailure(r, 'binding') === bind;
      }),
      { numRuns: 200 },
    );
  });
});