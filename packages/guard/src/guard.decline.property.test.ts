// Bug condition exploration (Property 1, explicit Deny and invalid decline part).
// EXPECTED TO FAIL on unfixed code. Requirements 1.3, 2.7, 2.9.
// **Validates: Requirements 2.7, 2.9**
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { denyReason } from './core/deny.js';
import type { DeclineVariant } from './e2e/wallet-double.js';
import { createE2eHarness, E2E_STORE, type E2eHarness } from './e2e/harness.js';
import { ASSUME, callJson, NO_ANSWER_DEADLINE_MS, ownerMessages, relayPosts, stderrOf, waitForLink } from './e2e/fatigue-support.js';

const DECLINED_TEXT = 'Denied: your owner pressed Deny, so no ghost let this action through. Do not retry on your own; ask your owner first.';

/** Starts a Guard run, waits for the approval message, lets `act` answer, and returns the finished run. */
async function runWithAnswer(h: E2eHarness, act: (link: string) => Promise<unknown>) {
  const pending = h.runGuard({ argv: ASSUME });
  const link = await waitForLink(h);
  await act(link);
  return pending;
}

/**
 * Like 
unWithAnswer, then moves the manual clock one second at a time until the run ends. An ignored
 * decline makes the Guard sleep until its deadline, and only polls move this clock on their own.
 */
async function runToEnd(h: E2eHarness, act: (link: string) => Promise<unknown>) {
  let finished = false;
  const pending = h.runGuard({ argv: ASSUME }).finally(() => {
    finished = true;
  });
  await act(await waitForLink(h));
  while (!finished) {
    await h.clock.advance(1000);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return pending;
}
describe('Property 1 (exploration): an explicit Deny reaches the Guard', () => {
  it('a valid decline ends the wait at once with owner_declined and is recorded', async () => {
    const h = await createE2eHarness();
    h.respondWith(undefined);
    const run = await runWithAnswer(h, (link) => h.wallet.decline(link, h.keys.owner));
    expect(run.exitCode).toBe(2);
    expect(stderrOf(run)).toContain(DECLINED_TEXT);
    expect(run.virtualMs).toBeLessThan(NO_ANSWER_DEADLINE_MS);
    expect(h.fs.read(`${E2E_STORE}/retry-denials.json`)).toBeDefined();
  }, 60_000);
});

describe('Property 1 (exploration): an invalid decline is ignored', () => {
  const cases: readonly { name: string; variant: DeclineVariant; signer: 'owner' | 'attacker' }[] = [
    { name: 'unsigned', variant: 'unsigned', signer: 'owner' },
    { name: 'wrong key', variant: 'valid', signer: 'attacker' },
    { name: 'wrong nonce', variant: 'wrong_nonce', signer: 'owner' },
    { name: 'wrong audience', variant: 'wrong_audience', signer: 'owner' },
    { name: 'malformed', variant: 'malformed', signer: 'owner' },
    { name: 'truncated', variant: 'truncated', signer: 'owner' },
  ];

  for (const c of cases) {
    it(`${c.name}: never owner_declined, never exit 0, ends with owner_no_answer at the normal deadline`, async () => {
      const h = await createE2eHarness();
      h.respondWith(undefined);
      const run = await runToEnd(h, (link) => h.wallet.decline(link, h.keys[c.signer], c.variant));
      expect(run.exitCode).toBe(2);
      expect(stderrOf(run)).not.toContain(DECLINED_TEXT);
      expect(stderrOf(run)).toContain(denyReason('owner_no_answer'));
      expect(run.virtualMs).toBeGreaterThanOrEqual(NO_ANSWER_DEADLINE_MS);
    }, 60_000);
  }
});

describe('Property 11: a valid decline ends the wait at once and is recorded', () => {
  it('at a random poll delay the run ends on that poll, and the same action is then refused', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 40 }), fc.stringMatching(/^[A-Za-z]{3,10}$/), async (delaySeconds, word) => {
        const h = await createE2eHarness();
        h.respondWith(undefined);
        const call = callJson('Bash', { command: `echo ${word}` });
        const pending = h.runGuard({ argv: ASSUME, stdin: call });
        const link = await waitForLink(h);
        for (let i = 0; i < delaySeconds; i += 1) {
          await h.clock.advance(1000);
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        expect((await h.wallet.decline(link, h.keys.owner)).ok).toBe(true);
        const run = await pending;

        expect(run.exitCode).toBe(2);
        expect(stderrOf(run)).toContain(DECLINED_TEXT);
        expect(run.virtualMs).toBeLessThanOrEqual(delaySeconds * 1000 + 5000);
        expect(run.virtualMs).toBeLessThan(NO_ANSWER_DEADLINE_MS);

        const again = await h.runGuard({ argv: ASSUME, stdin: call });
        expect(again.exitCode).toBe(2);
        expect(stderrOf(again)).toContain('Denied again');
        expect(relayPosts(h)).toBe(1);
        expect(ownerMessages(h)).toBe(1);
      }),
      { numRuns: 4 },
    );
  }, 120_000);
});
