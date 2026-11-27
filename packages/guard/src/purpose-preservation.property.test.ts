// live-run-findings, task 1.3 (finding 8): preservation test, observed on the unfixed code.
// Property 3: when no non-secret guard.env value occurs in the command (isBugCondition_8 is false), the
// purpose (Relay), Telegram text, stderr and guard.log tool field equal the original behavior: every
// guard.env value and both secrets are replaced by `[redacted]`, longest first. The token and the chat id
// are still redacted. The oracle below is the original rule, kept on purpose.
// **Validates: Requirements 3.8**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { denyReason } from './core/deny.js';
import { ENV_FILE_VAR } from './config/types.js';
import { createE2eHarness, E2E_BOT_TOKEN, E2E_CHAT_ID } from './e2e/harness.js';
import { ASSUME, callJson, waitForLink } from './e2e/fatigue-support.js';

const ENV_FILE = '/cfg/guard.env';

/** Original oracle: redact every file value and both secrets, longest first. */
function originalRedact(text: string, fileValues: readonly string[]): string {
  const all = [...fileValues, E2E_BOT_TOKEN, E2E_CHAT_ID].filter((s) => s.length > 0);
  let out = text;
  for (const secret of [...new Set(all)].sort((a, b) => b.length - a.length)) out = out.split(secret).join('[redacted]');
  return out;
}

// Values that occur in neither the command, the tool name nor the secrets.
const nonSecretValue = fc.constantFrom('7', '9', 'QQ', 'zz', 'QQ77');
const commandPart = fc.constantFrom('git status', 'echo hello', 'ls -la', 'cat notes.txt');
const embedded = fc.subarray([E2E_BOT_TOKEN, E2E_CHAT_ID]);

describe('Property 3 (preservation): commands without non-secret guard.env values', () => {
  it('purpose, Telegram text, stderr and log equal the original behavior; secrets stay redacted', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(nonSecretValue, { maxLength: 4 }),
        fc.array(commandPart, { minLength: 1, maxLength: 3 }),
        embedded,
        async (values, parts, secretsInCommand) => {
          const lines = ['TTT_GUARD_DEV=1', ...values.map((v, i) => `X_VALUE_${i}=${v}`)];
          const fileValues = ['1', ...values];
          const h = await createE2eHarness({ env: { [ENV_FILE_VAR]: ENV_FILE } });
          h.fs.seedFile(ENV_FILE, `${lines.join('\n')}\n`, 0o600);
          h.respondWith(undefined);

          const tool = 'ttt_tool_run';
          const command = [...parts, ...secretsInCommand].join(' ');
          // isBugCondition_8 is false: no non-secret file value occurs in the command or the tool name.
          for (const v of fileValues.filter((x) => x !== '1')) expect(`${tool}: ${command}`.includes(v)).toBe(false);

          const pending = h.runGuard({ argv: ASSUME, stdin: callJson(tool, { command }) });
          const link = await waitForLink(h);
          const declined = await h.wallet.decline(link, h.keys.owner);
          const run = await pending;

          expect(declined.ok).toBe(true);
          if (!declined.ok) return;
          const expected = originalRedact(`${tool}: ${command}`, fileValues);
          expect(declined.value.challenge.purpose).toBe(expected);
          expect(h.telegram.messages[0]?.text).toContain(expected);
          expect(run.stderr.join('')).toBe(`${denyReason('owner_declined')}\n`);
          expect(run.log[0]?.['tool']).toBe(originalRedact(tool, fileValues));
          for (const secret of secretsInCommand) {
            expect(declined.value.challenge.purpose).not.toContain(secret);
            expect(h.telegram.messages[0]?.text ?? '').not.toContain(secret);
          }
        },
      ),
      { numRuns: 12 },
    );
  }, 60_000);
});
