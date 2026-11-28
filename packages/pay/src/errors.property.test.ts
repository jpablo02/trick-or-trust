import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { payCodeFromDeny, payError, payErrorMessage } from './errors.js';

// Every payment path (pay tool, ask path, Gatekeeper path) builds its refusal through `payError(code)`.
// The ask paths return the Guard code `retry_cooldown`, which the pay tool maps with `payCodeFromDeny`.
const SOURCES = {
  pay_tool: () => payError('retry_cooldown').message,
  ask_path: () => payError(payCodeFromDeny('retry_cooldown')).message,
  gatekeeper_path: () => payError(payCodeFromDeny('retry_cooldown')).message,
  catalog: () => payErrorMessage('retry_cooldown'),
} as const;

describe('payment cooldown wording (property)', () => {
  /**
   * Feature: live-run-findings, Property 8: Bug Condition - Payment cooldown wording
   * **Validates: Requirements 2.6**
   */
  it('says a payment of this amount to this shop was declined a few minutes ago, never "exact action"', () => {
    fc.assert(
      fc.property(fc.constantFrom(...(Object.keys(SOURCES) as (keyof typeof SOURCES)[])), (source) => {
        const message = SOURCES[source]();
        expect(message).toContain('a payment of this amount to this shop was declined a few minutes ago');
        expect(message).not.toContain('exact action');
        expect(message).toContain('Do not retry on your own');
      }),
    );
  });
});
