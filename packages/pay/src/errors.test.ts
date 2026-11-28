import { DENY_CODES, denyReason } from '@trick-or-trust/guard';
import { describe, expect, it } from 'vitest';
import {
  isPayErrorCode,
  PAY_ERROR_CODES,
  PAY_GUARD_CODES,
  PAY_OWN_CODES,
  payCodeFromDeny,
  payError,
  payErrorMessage,
} from './errors.js';

describe('pay error catalog', () => {
  it('has a fixed message with the retry hint for every code', () => {
    for (const code of PAY_ERROR_CODES) {
      const message = payErrorMessage(code);
      expect(message, code).toContain('Do not retry on your own');
      expect(message.length, code).toBeLessThanOrEqual(200);
    }
  });

  it('holds no path, stack, key or URL text in any message', () => {
    for (const code of PAY_ERROR_CODES) {
      const message = payErrorMessage(code);
      expect(message, code).not.toMatch(/[\\/]|0x[0-9a-fA-F]{8}|\bat \w+\.|https?:|Error:/);
    }
  });

  it('lists the codes of the design', () => {
    for (const code of [
      'url_invalid',
      'requirements_unsupported',
      'amount_invalid',
      'payer_mismatch',
      'revocation_unreadable',
      'mandate_store_unreadable',
      'ledger_unreadable',
      'ledger_busy',
      'ledger_full',
      'purpose_too_long',
      'key_unreadable',
      'time_budget',
      'owner_no_answer',
      'owner_declined',
      'owner_paused',
      'retry_cooldown',
      'notify_failed',
      'fetch_failed',
      'response_too_large',
      'timeout',
      'payment_failed',
      'internal_error',
    ]) {
      expect(isPayErrorCode(code), code).toBe(true);
    }
  });

  it('words retry_cooldown for payments, apart from the shell-command text', () => {
    const pay = payErrorMessage('retry_cooldown');
    expect(pay).not.toBe(denyReason('retry_cooldown'));
    expect(pay).toContain('Do not retry on your own');
    expect(denyReason('retry_cooldown')).toContain('Do not retry on your own');
  });

  it('has no duplicate code and keeps the pay codes apart from the Guard codes', () => {
    expect(new Set(PAY_ERROR_CODES).size).toBe(PAY_ERROR_CODES.length);
    const guardSet = new Set<string>(DENY_CODES);
    for (const code of PAY_OWN_CODES) expect(guardSet.has(code), code).toBe(false);
    for (const code of PAY_GUARD_CODES) expect(guardSet.has(code), code).toBe(true);
  });

  it('payError builds the tool shape and turns an unknown code into internal_error', () => {
    expect(payError('url_invalid')).toEqual({ ok: false, code: 'url_invalid', message: payErrorMessage('url_invalid') });
    const unknown = payError('nope' as never);
    expect(unknown.code).toBe('internal_error');
    expect(unknown.message).toBe(payErrorMessage('internal_error'));
  });

  it('maps a Guard deny code the pay tool does not return to internal_error', () => {
    expect(payCodeFromDeny('owner_declined')).toBe('owner_declined');
    expect(payCodeFromDeny('args_invalid')).toBe('internal_error');
    expect(payCodeFromDeny('env_file_in_repo')).toBe('internal_error');
    for (const code of DENY_CODES) expect(isPayErrorCode(payCodeFromDeny(code))).toBe(true);
  });
});
