import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ALERT_TEXT, PUSH_TIMEOUT_MS, buildPushPayload, chooseTelegram, pushTtl } from './push-alert.js';

describe('push alert helpers', () => {
  // Feature: wallet-push, Property 6: Push content is fixed and bounded
  // **Validates: Requirements 5.1, 5.6**
  it('Property 6: payload is exactly { url }, carries no purpose/amount/counterparty, TTL is max(0, floor(window))', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[0-9a-f]{1,40}$/),
        fc.string({ minLength: 4, maxLength: 60 }),
        fc.string({ minLength: 4, maxLength: 60 }),
        fc.string({ minLength: 4, maxLength: 60 }),
        fc.double({ min: -1e6, max: 1e6, noNaN: true }),
        (id, purpose, amount, counterparty, windowSeconds) => {
          const link = `https://wallet.example/#/approve/${id}`;
          const payload = buildPushPayload(link);
          const parsed: unknown = JSON.parse(payload);
          expect(parsed).toEqual({ url: link });
          expect(Object.keys(parsed as object)).toEqual(['url']);
          // Purpose, amount and counterparty are not inputs; mark them with a char the link never has.
          for (const text of [purpose, amount, counterparty]) {
            const marked = `~${text}~`;
            expect(payload.includes(marked)).toBe(false);
          }
          expect(payload.includes(ALERT_TEXT)).toBe(false);
          expect(pushTtl(windowSeconds)).toBe(Math.max(0, Math.floor(windowSeconds)));
        },
      ),
      { numRuns: 200 },
    );
  });

  it('keeps the fixed constants', () => {
    expect(ALERT_TEXT).toBe('Your agent is waiting for your signature');
    expect(PUSH_TIMEOUT_MS).toBe(5000);
  });
});
