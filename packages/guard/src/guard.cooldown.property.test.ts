// Bug condition exploration (Property 1, repeat part). EXPECTED TO FAIL on unfixed code.
// Requirements 1.1, 1.2, 2.1, 2.2.
// **Validates: Requirements 2.1, 2.2**
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { denyReason } from './core/deny.js';
import { createE2eHarness } from './e2e/harness.js';
import { ASSUME, callJson, ownerMessages, REASON_MAX, relayPosts, RETRY_HINT, stderrOf } from './e2e/fatigue-support.js';

const arbName = fc.stringMatching(/^[A-Za-z][A-Za-z0-9_]{0,11}$/);
const arbValue = fc.stringMatching(/^[A-Za-z0-9]{1,12}$/);
const arbInput = fc.uniqueArray(fc.tuple(fc.stringMatching(/^[a-z]{1,6}$/), arbValue), {
  minLength: 2,
  maxLength: 4,
  selector: ([k]) => k,
});
const arbRetryDelaySeconds = fc.integer({ min: 1, max: 599 });

describe('Property 1 (exploration): a denied action repeated inside the cooldown', () => {
  it('is refused at once with retry_cooldown, no Relay post and no Owner message', async () => {
    await fc.assert(
      fc.asyncProperty(arbName, arbInput, arbRetryDelaySeconds, async (tool, entries, delaySeconds) => {
        const h = await createE2eHarness();
        h.respondWith(undefined); // the Owner stays silent
        const input = Object.fromEntries(entries);
        const reordered = Object.fromEntries([...entries].reverse());

        const first = await h.runGuard({ argv: ASSUME, stdin: callJson(tool, input) });
        expect(first.exitCode).toBe(2);
        expect(stderrOf(first)).toContain(denyReason('owner_no_answer'));
        const postsBefore = relayPosts(h);
        const messagesBefore = ownerMessages(h);

        await h.clock.advance(delaySeconds * 1000);
        const second = await h.runGuard({ argv: ASSUME, stdin: callJson(tool, reordered) });

        const text = stderrOf(second);
        expect(second.exitCode).toBe(2);
        expect(second.log.at(-1)?.['decision']).toBe('deny');
        expect(text).toContain('Denied again');
        expect(text).toContain(RETRY_HINT);
        expect(text).not.toContain('Ask again');
        expect(text.trim().length).toBeLessThanOrEqual(REASON_MAX);
        expect(relayPosts(h) - postsBefore).toBe(0);
        expect(ownerMessages(h) - messagesBefore).toBe(0);
      }),
      { numRuns: 3 },
    );
  }, 120_000);

  it('the reported case: echo hola desde telegram retried at 285 s', async () => {
    const h = await createE2eHarness();
    h.respondWith(undefined);
    const call = callJson('Bash', { command: 'echo hola desde telegram' });
    await h.runGuard({ argv: ASSUME, stdin: call });
    const postsBefore = relayPosts(h);
    await h.clock.advance(285_000);
    const retry = await h.runGuard({ argv: ASSUME, stdin: call });
    expect(retry.exitCode).toBe(2);
    expect(stderrOf(retry)).toContain('Denied again');
    expect(relayPosts(h) - postsBefore).toBe(0);
    expect(ownerMessages(h)).toBe(1);
  }, 60_000);

  it('same executed content with a new explanation or spacing is retry_cooldown; other content is a new request', async () => {
    const arbWords = fc.array(fc.stringMatching(/^[a-z]{1,6}$/), { minLength: 1, maxLength: 3 });
    await fc.assert(
      fc.asyncProperty(
        arbWords,
        fc.stringMatching(/^[A-Za-z ]{0,12}$/),
        fc.stringMatching(/^[A-Za-z ]{0,12}$/),
        fc.stringMatching(/^[ \t]{1,3}$/),
        fc.integer({ min: 1, max: 599 }),
        async (words, explanationA, explanationB, gap, delaySeconds) => {
          const command = words.join(' ');
          const h = await createE2eHarness();
          h.respondWith(undefined);
          const first = await h.runGuard({
            argv: ASSUME,
            stdin: callJson('executeBash', { command, explanation: explanationA }),
          });
          expect(first.exitCode).toBe(2);
          const postsBefore = relayPosts(h);
          const messagesBefore = ownerMessages(h);
          await h.clock.advance(delaySeconds * 1000);

          const repeat = await h.runGuard({
            argv: ASSUME,
            stdin: callJson('executeBash', { explanation: explanationB, command: ` ${words.join(gap)} ` }),
          });
          expect(repeat.exitCode).toBe(2);
          expect(stderrOf(repeat)).toContain('Denied again');
          expect(relayPosts(h) - postsBefore).toBe(0);
          expect(ownerMessages(h) - messagesBefore).toBe(0);

          const other = await h.runGuard({
            argv: ASSUME,
            stdin: callJson('executeBash', { command: `${command} other`, explanation: explanationB }),
          });
          expect(stderrOf(other)).not.toContain('Denied again');
          expect(relayPosts(h) - postsBefore).toBe(1);
        },
      ),
      { numRuns: 3 },
    );
  }, 120_000);

  it('denyReason(owner_no_answer) tells the agent not to retry and never says "Ask again"', () => {
    const text = denyReason('owner_no_answer');
    expect(text).toContain(RETRY_HINT);
    expect(text).not.toContain('Ask again');
    expect(text.length).toBeLessThanOrEqual(REASON_MAX);
  });
});
