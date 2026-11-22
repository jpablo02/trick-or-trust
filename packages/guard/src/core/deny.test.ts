import { FAILURE_REASONS } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import {
  DENY_CODES,
  DENY_REASON_MAX_LENGTH,
  RETRY_HINT,
  denyCodeForSealFailure,
  denyReason,
  redact,
} from './deny.js';

const BANNED = /demon|devil|satan|possess|\bpact\b|summon|\bspell|witchcraft|ritual|curse/i;

describe('denyReason', () => {
  it('names every code the design lists', () => {
    for (const code of [
      'args_invalid', 'policy_invalid', 'env_file_in_repo', 'env_file_invalid', 'workspace_invalid',
      'key_store_unreadable', 'revocation_unreadable', 'binding_invalid', 'binding_missing',
      'binding_unverifiable', 'owner_no_answer', 'relay_bad_answer', 'relay_unreachable',
      'relay_unavailable', 'relay_rejected', 'notify_failed', 'config_missing', 'time_budget',
      'log_unavailable', 'internal_error', 'internal_timeout', 'input_timeout', 'input_invalid',
    ]) {
      expect(DENY_CODES).toContain(code);
    }
  });

  it('gives each code one plain sentence within the limit, with no path, stack or exception name', () => {
    for (const code of DENY_CODES) {
      const text = denyReason(code);
      expect(text.length).toBeGreaterThan(0);
      expect(text.length).toBeLessThanOrEqual(DENY_REASON_MAX_LENGTH);
      expect(text).not.toMatch(/[\\/]|\bat .*\(|Error\b|Exception|node:|\.ts\b|\.js\b/);
      expect(text).not.toMatch(BANNED);
      expect(text.startsWith('Denied')).toBe(true);
      expect(text).toContain(RETRY_HINT);
      expect(text).not.toContain('Ask again');
      expect(text).not.toMatch(/[\u0000-\u001f\u007f]/);
    }
  });

  it('includes the cooldown, decline and pause codes', () => {
    for (const code of ['retry_cooldown', 'owner_declined', 'owner_paused']) {
      expect(DENY_CODES).toContain(code);
    }
  });

  it('adds sanitized names for codes that name them', () => {
    const text = denyReason('config_missing', ['TTT_RELAY_ORIGIN', 'TTT_BOT_TOKEN']);
    expect(text).toContain('TTT_RELAY_ORIGIN, TTT_BOT_TOKEN');
    expect(denyReason('input_invalid', ['session_id'])).toContain('session_id');
  });

  it('strips unsafe characters from names and stays within the limit', () => {
    const text = denyReason('config_missing', ['C:\\secret\\path', 'A'.repeat(500), 'B'.repeat(500)]);
    expect(text).not.toContain('\\');
    expect(text).not.toContain('Csecretpath');
    expect(text.length).toBeLessThanOrEqual(DENY_REASON_MAX_LENGTH);
  });

  it('falls back to the plain text when names are empty or the code takes none', () => {
    expect(denyReason('config_missing', [])).toBe(denyReason('config_missing'));
    expect(denyReason('relay_rejected', ['X'])).toBe(denyReason('relay_rejected'));
  });
});

describe('denyCodeForSealFailure', () => {
  it('maps every Seal failure reason to a code in both contexts', () => {
    for (const reason of FAILURE_REASONS) {
      expect(DENY_CODES).toContain(denyCodeForSealFailure(reason));
      expect(DENY_CODES).toContain(denyCodeForSealFailure(reason, 'binding'));
    }
  });

  it('maps response failures', () => {
    expect(denyCodeForSealFailure('invalid_signature')).toBe('signature_mismatch');
    expect(denyCodeForSealFailure('expired')).toBe('response_expired');
    expect(denyCodeForSealFailure('nonce_reused')).toBe('response_mismatch');
    expect(denyCodeForSealFailure('nonce_mismatch')).toBe('response_mismatch');
    expect(denyCodeForSealFailure('claim_not_found')).toBe('response_rejected');
  });

  it('maps binding failures', () => {
    expect(denyCodeForSealFailure('expired', 'binding')).toBe('binding_invalid');
    expect(denyCodeForSealFailure('revoked', 'binding')).toBe('binding_invalid');
    expect(denyCodeForSealFailure('revocation_unavailable', 'binding')).toBe('revocation_unreadable');
    expect(denyCodeForSealFailure('verification_error', 'binding')).toBe('binding_unverifiable');
  });
});

describe('redact', () => {
  it('removes every occurrence of each secret', () => {
    expect(redact('bot123:ABC at chat 42, again bot123:ABC', ['bot123:ABC', '42'])).toBe(
      '[redacted] at chat [redacted], again [redacted]',
    );
  });

  it('removes the longest secret first when secrets overlap', () => {
    expect(redact('token=abcdef', ['abc', 'abcdef'])).toBe('token=[redacted]');
  });

  it('ignores empty secrets and leaves other text unchanged', () => {
    expect(redact('nothing here', ['', 'zzz'])).toBe('nothing here');
  });
});
