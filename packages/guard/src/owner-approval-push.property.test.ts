import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { harness, type PushBehaviour, type TelegramBehaviour } from './owner-approval-push.test-helpers.js';
import { FALLBACK_NOTICE } from './push-alert.js';

const isNotice = (t: string): boolean => t === FALLBACK_NOTICE;

describe('askOwner push step', () => {
  // Feature: wallet-push, Property 5: Telegram versus push decision
  // **Validates: Requirements 5.2, 5.3, 5.4, 5.5, 5.7, 5.10**
  it('Property 5: Telegram versus push decision', async () => {
    const push = fc.constantFrom<PushBehaviour | 'none'>('none', 'sent', 'gone', 'failed', 'throw', 'hang');
    const telegram = fc.constantFrom<TelegramBehaviour>('ok', 'fail', 'fail_notice');
    await fc.assert(
      fc.asyncProperty(push, telegram, fc.boolean(), async (pushB, telegramB, forgetFails) => {
        const h = harness({ push: pushB, telegram: telegramB, forgetFails });
        const first = await h.ask();
        const approvals = h.telegram.filter((t) => !isNotice(t));
        const notices = h.telegram.filter(isNotice);

        const pushSent = pushB === 'sent';
        const gone = pushB === 'gone';
        expect(approvals.length).toBe(pushSent ? 0 : 1);
        expect(notices.length).toBe(gone ? 1 : 0);
        expect(h.forgets()).toBe(gone ? 1 : 0);
        if (pushB === 'failed' || pushB === 'throw' || pushB === 'hang') expect(h.hasSubscription()).toBe(true);

        // Approval accepted (push or Telegram): the flow goes on and ends with no answer. Else the Telegram code.
        const approvalSent = pushSent || telegramB !== 'fail';
        expect(first.challengeId).not.toBe('');
        expect(first.outcome).toEqual({ exit: 2, code: approvalSent ? 'owner_no_answer' : 'notify_failed', names: undefined });

        // A later approval after a successful delete: Telegram only, no notice.
        if (gone && !forgetFails) {
          const before = h.telegram.length;
          const sendsBefore = h.sends.length;
          await h.ask();
          const later = h.telegram.slice(before);
          expect(later.length).toBe(1);
          expect(later.some(isNotice)).toBe(false);
          expect(h.sends.length).toBe(sendsBefore);
        }
      }),
      { numRuns: 100 },
    );
  });
});
