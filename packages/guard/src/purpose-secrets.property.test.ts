// live-run-findings, task 1.2 (finding 8): the bot token and the chat id never leak.
// Property 2 (Guard half): neither secret reaches the Relay purpose, the Telegram text, stderr or the
// guard.log tool field. Both secrets come from the process environment (the harness default).
// Non-secret guard.env values include substrings of the secrets ("42", "123", "E2E"), and the command
// embeds the secrets next to them, so overlapping matches must still be redacted (longest first).
// **Validates: Requirements 1.8, 2.8, 2.11**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ENV_FILE_VAR } from './config/types.js';
import { createE2eHarness, E2E_BOT_TOKEN, E2E_CHAT_ID } from './e2e/harness.js';
import { ASSUME, callJson, waitForLink } from './e2e/fatigue-support.js';

const ENV_FILE = '/cfg/guard.env';
const SECRETS = [E2E_BOT_TOKEN, E2E_CHAT_ID];

const nonSecretValue = fc.constantFrom('1', '4', '42', '424', '123', '123456', 'E2E', 'SECRET', 'TOKEN', ':', '-');
const filler = fc.constantFrom('--max-amount 10000', '42', '123456', 'E2E', 'x');

describe('Property 2 (Guard): the token and the chat id never leave the Guard', () => {
  it('no secret in the Relay purpose, Telegram text, stderr or log tool field', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(nonSecretValue, { maxLength: 4 }),
        fc.array(filler, { minLength: 1, maxLength: 3 }),
        fc.boolean(),
        async (values, parts, chatFirst) => {
          const lines = ['TTT_GUARD_DEV=1', ...values.map((v, i) => `X_VALUE_${i}=${v}`)];
          const h = await createE2eHarness({ env: { [ENV_FILE_VAR]: ENV_FILE } });
          h.fs.seedFile(ENV_FILE, `${lines.join('\n')}\n`, 0o600);
          h.respondWith(undefined);

          const secrets = chatFirst ? [E2E_CHAT_ID, E2E_BOT_TOKEN] : [E2E_BOT_TOKEN, E2E_CHAT_ID];
          const command = ['ttt-pay pay', ...parts, ...secrets, `${E2E_CHAT_ID}${E2E_BOT_TOKEN}`].join(' ');
          const tool = `ttt_tool_${E2E_CHAT_ID}`;
          const pending = h.runGuard({ argv: ASSUME, stdin: callJson(tool, { command }) });
          const link = await waitForLink(h);
          const declined = await h.wallet.decline(link, h.keys.owner);
          const run = await pending;

          expect(declined.ok).toBe(true);
          if (!declined.ok) return;
          const surfaces = [
            declined.value.challenge.purpose,
            h.telegram.messages[0]?.text ?? '',
            run.stderr.join(''),
            String(run.log[0]?.['tool'] ?? ''),
          ];
          for (const text of surfaces) for (const secret of SECRETS) expect(text).not.toContain(secret);
        },
      ),
      { numRuns: 12 },
    );
  }, 60_000);
});
