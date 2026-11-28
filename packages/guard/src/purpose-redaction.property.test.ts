// live-run-findings, task 1.1 (finding 8): exploration test, bug condition.
// Property 1: the Guard shows every non-secret `guard.env` value as typed. Only the bot token and the
// chat id are replaced by `[redacted]`.
// EXPECTED TO FAIL on unfixed code: with TTT_GUARD_DEV=1 in guard.env, `--max-amount 10000` is shown as
// `--max-amount [redacted]0000`.
// **Validates: Requirements 1.8, 2.8**
import fc from 'fast-check';
import { describe, it } from 'vitest';
import { expect } from 'vitest';
import { denyReason } from './core/deny.js';
import { ENV_FILE_VAR } from './config/types.js';
import { createE2eHarness, E2E_BOT_TOKEN, E2E_CHAT_ID } from './e2e/harness.js';
import { ASSUME, callJson, waitForLink } from './e2e/fatigue-support.js';

const ENV_FILE = '/cfg/guard.env';
const SECRETS = [E2E_BOT_TOKEN, E2E_CHAT_ID];

/** The expected text: the input with only the token and the chat id replaced, longest first. */
function onlySecretsRedacted(text: string): string {
  let out = text;
  for (const secret of [...SECRETS].sort((a, b) => b.length - a.length)) out = out.split(secret).join('[redacted]');
  return out;
}

const shortValue = fc.constantFrom('1', '0', 'true', 'false', '/tmp', 'a', '10', 'C:\\x');
const extraEntries = fc.array(
  fc.tuple(fc.stringMatching(/^[A-Z][A-Z0-9_]{0,10}$/).map((n) => `X_${n}`), shortValue),
  { maxLength: 4 },
);
const amount = fc.constantFrom('10000', '50000', '100', '1', '0', '100000');
const embedded = fc.subarray([E2E_BOT_TOKEN, E2E_CHAT_ID]);

describe('Property 1 (bug condition): the Guard shows non-secret guard.env values as typed', () => {
  it('purpose (Relay), Telegram text, stderr and log tool field redact only the token and the chat id', async () => {
    await fc.assert(
      fc.asyncProperty(extraEntries, amount, embedded, shortValue, async (entries, max, secretsInCommand, toolValue) => {
        const lines = ['TTT_GUARD_DEV=1', ...entries.map(([k, v]) => `${k}=${v}`)];
        const h = await createE2eHarness({ env: { [ENV_FILE_VAR]: ENV_FILE } });
        h.fs.seedFile(ENV_FILE, `${lines.join('\n')}\n`, 0o600);
        h.respondWith(undefined);

        const tool = `ttt_tool_${toolValue}`;
        const command = ['ttt-pay mandate receive --max-amount', max, ...secretsInCommand].join(' ');
        const pending = h.runGuard({ argv: ASSUME, stdin: callJson(tool, { command }) });
        const link = await waitForLink(h);
        const declined = await h.wallet.decline(link, h.keys.owner);
        const run = await pending;

        const expected = onlySecretsRedacted(`${tool}: ${command}`);
        expect(declined.ok).toBe(true);
        if (!declined.ok) return;
        // Purpose posted to the Relay.
        expect(declined.value.challenge.purpose).toBe(expected);
        // Telegram text.
        expect(h.telegram.messages[0]?.text).toContain(expected);
        // stderr: the catalog reason only, and no secret.
        const stderr = run.stderr.join('');
        expect(stderr).toBe(`${denyReason('owner_declined')}\n`);
        for (const secret of SECRETS) expect(stderr).not.toContain(secret);
        // guard.log tool field.
        expect(run.log[0]?.['tool']).toBe(onlySecretsRedacted(tool));
      }),
      { numRuns: 12 },
    );
  }, 60_000);
});
