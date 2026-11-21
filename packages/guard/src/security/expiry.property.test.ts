// Feature: guard, Property 17
// Property 17: Responses at or after expiry are denied.
// **Validates: Requirements 20.4**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { denyReason } from '../core/deny.js';
import { POLL_TIMEOUT_MS } from '../relay-client.js';
import { CHAOS_START_MS, runGuardWithChaos, type ChaosAnswer } from '../testing/index.js';

const NUM_RUNS = 100;
const WINDOW_MS = 86_400_000;
/** How far past expiry (start + 280 s) a waiting poll may run in the scripts below. */
const MAX_LATE_MS = 8000;

/** `noise` ms of waiting, spent as 204 polls that each last at most one poll timeout. */
function waitingPolls(totalMs: number): ChaosAnswer[] {
  const polls: ChaosAnswer[] = [];
  for (let left = totalMs; left > 0; left -= POLL_TIMEOUT_MS) {
    polls.push({ kind: 'raw', status: 204, body: '', delayMs: Math.min(left, POLL_TIMEOUT_MS) });
  }
  return polls;
}

describe('Property 17: responses at or after expiry are denied', () => {
  it('never accepts a valid owner response that would arrive at expiresAt or later', async () => {
    // The last poll starts before expiry and the Relay would hold it past expiry.
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: MAX_LATE_MS - 1 }),
        fc.integer({ min: 1, max: POLL_TIMEOUT_MS }),
        async (offset, extra) => {
          // Last poll lasts `held` ms and must start before expiry: held > offset.
          const held = Math.min(POLL_TIMEOUT_MS, offset + extra);
          const run0 = await runGuardWithChaos({ script: [{ kind: 'drop' }] });
          const expiresAt = run0.posted!.expiresAt;
          const lifetimeMs = expiresAt - CHAOS_START_MS;
          const before = lifetimeMs + offset - held; // time spent waiting before the last poll
          const run = await runGuardWithChaos({
            script: [...waitingPolls(before), { kind: 'signed', signer: 'owner', target: 'posted', delayMs: held }],
          });
          // Polls are capped at the poll deadline, so the answer is normally cut: owner_no_answer.
          // A poll that starts within the minimum request timeout of the deadline can still deliver
          // it a few ms late; the Seal then rejects it as expired.
          const delivered200 = run.delivered.some((d) => d.status === 200);
          expect(run.exitCode).toBe(2);
          expect(run.stdout).toEqual([]);
          expect(run.stderr).toEqual([
            `${denyReason(delivered200 ? 'response_expired' : 'owner_no_answer')}\n`,
          ]);
          expect(run.log).toMatchObject([{ decision: 'deny' }]);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  }, 300_000);

  it('denies when the Relay is still holding the answer at expiry: the Guard stops polling', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: WINDOW_MS }), async (overshoot) => {
        const probe = await runGuardWithChaos({ script: [{ kind: 'drop' }] });
        const lifetimeMs = probe.posted!.expiresAt - CHAOS_START_MS;
        // Waiting polls run past expiry (by at most one poll); the owner answer is never read.
        const run = await runGuardWithChaos({
          script: [
            ...waitingPolls(lifetimeMs + (overshoot % MAX_LATE_MS)),
            { kind: 'signed', signer: 'owner', target: 'posted', delayMs: 0 },
          ],
        });
        expect(run.exitCode).toBe(2);
        expect(run.stdout).toEqual([]);
        expect(run.stderr).toEqual([`${denyReason('owner_no_answer')}\n`]);
        expect(run.delivered.every((d) => d.status !== 200)).toBe(true);
      }),
      { numRuns: NUM_RUNS },
    );
  }, 300_000);
});
