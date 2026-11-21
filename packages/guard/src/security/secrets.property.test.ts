// Property 33: secrets never reach any output.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  agentKey,
  arbChaosScript,
  CHAOS_ENV,
  CHAOS_LOG,
  runGuardWithChaos,
  type ChaosAnswer,
  type ChaosRunOptions,
  type NetStep,
} from '../testing/index.js';

const ENV_FILE = '/secrets/guard.env';
const TELEGRAM = 'https://api.telegram.org/';
const VALID: readonly ChaosAnswer[] = [{ kind: 'signed', signer: 'owner', target: 'posted', delayMs: 0 }];

const arbToken = fc
  .tuple(fc.stringMatching(/^[1-9][0-9]{7,9}$/), fc.stringMatching(/^[A-Za-z0-9_-]{35}$/))
  .map(([id, rest]) => `${id}:${rest}`);
// Positive ids start with 9 and negative group ids with -100, so neither can match a timestamp.
const arbChatId = fc.oneof(
  fc.stringMatching(/^9[0-9]{9}$/),
  fc.stringMatching(/^[0-9]{10}$/).map((s) => `-100${s}`),
);
const arbExtra = fc.uniqueArray(fc.stringMatching(/^[A-Za-z0-9]{14,24}$/), { minLength: 0, maxLength: 4 });

type Where = 'env' | 'file';
type Failure = 'none' | 'post' | 'notify-status' | 'notify-drop' | 'unbound' | 'bad-file';

interface Scenario {
  readonly token: string;
  readonly chatId: string;
  readonly extras: readonly string[];
  readonly where: Where;
  readonly failure: Failure;
  readonly script: readonly ChaosAnswer[];
  readonly toolCarriesToken: boolean;
}

const arbScenario: fc.Arbitrary<Scenario> = fc
  .record({
    token: arbToken,
    chatId: arbChatId,
    extras: arbExtra,
    where: fc.constantFrom<Where>('env', 'file'),
    failure: fc.constantFrom<Failure>('none', 'post', 'notify-status', 'notify-drop', 'unbound', 'bad-file'),
    script: fc.oneof(fc.constant(VALID), arbChaosScript(3)),
    toolCarriesToken: fc.boolean(),
  })
  .filter((s) => new Set([s.token, s.chatId, ...s.extras]).size === s.extras.length + 2)
  // An unparseable env file gives the Guard no value to redact, so its secrets cannot appear in the tool name.
  .filter((s) => !(s.toolCarriesToken && s.where === 'file' && s.failure === 'bad-file'));

function fileText(s: Scenario): string {
  const lines = s.extras.map((v, i) => `K_EXTRA${i}=${v}`);
  if (s.where === 'file') lines.push(`TTT_TELEGRAM_BOT_TOKEN=${s.token}`, `TTT_TELEGRAM_CHAT_ID=${s.chatId}`);
  // A malformed file whose lines hold secrets: no `NAME=value` shape on the line.
  if (s.failure === 'bad-file') lines.push(`1 bad line ${s.token} ${s.chatId}`, `9x=${s.extras[0] ?? s.token}`);
  return `${lines.join('\n')}\n`;
}

function optionsFor(s: Scenario): ChaosRunOptions {
  const env: Record<string, string> = { ...CHAOS_ENV, TTT_GUARD_ENV_FILE: ENV_FILE };
  delete env['TTT_TELEGRAM_BOT_TOKEN'];
  delete env['TTT_TELEGRAM_CHAT_ID'];
  if (s.where === 'env') {
    env['TTT_TELEGRAM_BOT_TOKEN'] = s.token;
    env['TTT_TELEGRAM_CHAT_ID'] = s.chatId;
  }
  const echo = `bad request for ${TELEGRAM}bot${s.token}/sendMessage chat ${s.chatId} ${s.extras.join(' ')}`;
  const notify: NetStep | undefined =
    s.failure === 'notify-status'
      ? { status: 400, body: JSON.stringify({ ok: false, description: echo }) }
      : s.failure === 'notify-drop'
        ? { drop: 'connect' }
        : undefined;
  const tool = s.toolCarriesToken ? `send ${s.token} to ${s.chatId}` : 'sendMessage';
  return {
    script: s.script,
    env,
    stdinText: JSON.stringify({ tool_name: tool, tool_input: { text: s.token, chat: s.chatId } }),
    bound: s.failure !== 'unbound',
    ...(s.failure === 'post' ? { post: { status: 503, body: `relay down ${s.token}` } } : {}),
    ...(notify !== undefined ? { notify } : {}),
    setup: (fs) => fs.seedFile(ENV_FILE, fileText(s), 0o600),
  };
}

describe('secrets in outputs', () => {
  // Feature: guard, Property 33: Secrets never reach any output
  // **Validates: Requirements 10.6, 13.5, 13.12, 15.8**
  it('keeps the bot token, chat id, env-file values and private key out of stdout, stderr, log and Relay requests', async () => {
    const agentD = ((await agentKey()).privateJwk as { d?: string }).d;
    expect(agentD).toBeTruthy();
    await fc.assert(
      fc.asyncProperty(arbScenario, async (s) => {
        const run = await runGuardWithChaos(optionsFor(s));
        const secrets = [s.token, s.chatId, ...s.extras, agentD as string];
        const label = `${s.where}/${s.failure}`;

        const outputs: Record<string, string> = {
          stdout: run.stdout.join(''),
          stderr: run.stderr.join(''),
          log: run.fs.read(CHAOS_LOG) ?? '',
        };
        for (const [name, text] of Object.entries(outputs)) {
          for (const secret of secrets) expect(text.includes(secret), `${label}: ${name} leaks a secret`).toBe(false);
        }

        for (const req of run.requests) {
          const toTelegram = req.url.startsWith(TELEGRAM);
          const wire = JSON.stringify({ ...req, url: toTelegram ? '' : req.url });
          for (const secret of secrets) {
            // The Telegram call carries the token in its URL and the chat id in its body, nowhere else.
            if (toTelegram && (secret === s.token || secret === s.chatId)) continue;
            expect(wire.includes(secret), `${label}: request to ${req.url.split('/')[2]} leaks a secret`).toBe(false);
          }
          if (toTelegram) expect((req.body ?? '').includes(s.token), `${label}: token in Telegram body`).toBe(false);
        }
        if (s.failure === 'bad-file') expect(run.exitCode).toBe(2);
      }),
      { numRuns: 100 },
    );
  }, 600_000);
});
