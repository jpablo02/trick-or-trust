// live-run-findings, finding 8: only the bot token and chat id are redacted, never other guard.env values.
import { describe, expect, it } from 'vitest';
import { denyReason } from '../core/deny.js';
import { createE2eHarness, E2E_BOT_TOKEN } from './harness.js';
import { callJson, ownerMessages, waitForLink } from './fatigue-support.js';
import { parseApprovalLink } from '../wire/index.js';

const ASSUME = ['--assume-sensitive'];
const GUARD_ENV = '/home/tester/.trick-or-trust/guard.env';

async function relayPurpose(h: Awaited<ReturnType<typeof createE2eHarness>>, link: string): Promise<string> {
  const target = parseApprovalLink(link);
  if (!target.ok) throw new Error('bad link');
  const res = await h.relay.fetch(new Request(`${target.value.relay}/v1/challenges/${target.value.id}`));
  const body = (await res.json()) as { challenge?: { purpose?: string }; purpose?: string };
  return body.challenge?.purpose ?? body.purpose ?? '';
}

describe('purpose redaction e2e (finding 8)', () => {
  it('shows --max-amount 10000 unchanged even with TTT_GUARD_DEV=1 in guard.env', async () => {
    const h = await createE2eHarness();
    h.fs.seedFile(GUARD_ENV, `TTT_GUARD_DEV=1\nTTT_TELEGRAM_BOT_TOKEN=${E2E_BOT_TOKEN}\nTTT_TELEGRAM_CHAT_ID=4242\n`);
    h.respondWith(undefined);
    const pending = h.runGuard({
      argv: ASSUME,
      stdin: callJson('Bash', { command: 'ttt-pay mandate receive --max-amount 10000' }),
    });
    const link = await waitForLink(h);
    expect(ownerMessages(h)).toBe(1);
    const text = h.telegram.messages[0]?.text ?? '';
    expect(text).toContain('--max-amount 10000');
    expect(text).not.toContain('[redacted]');
    expect(await relayPurpose(h, link)).toContain('--max-amount 10000');
    await h.wallet.decline(link, h.keys.owner);
    const run = await pending;
    expect(run.exitCode).toBe(2);
    expect(run.stderr.join('')).toContain(denyReason('owner_declined'));
  });

  it('redacts a command that contains the token in Telegram, the Relay and the log', async () => {
    const h = await createE2eHarness();
    h.fs.seedFile(GUARD_ENV, `TTT_GUARD_DEV=1\nTTT_TELEGRAM_BOT_TOKEN=${E2E_BOT_TOKEN}\nTTT_TELEGRAM_CHAT_ID=4242\n`);
    h.respondWith(undefined);
    const pending = h.runGuard({ argv: ASSUME, stdin: callJson('Bash', { command: `echo ${E2E_BOT_TOKEN}` }) });
    const link = await waitForLink(h);
    const text = h.telegram.messages[0]?.text ?? '';
    expect(text).toContain('[redacted]');
    expect(text.replace('/bot' + E2E_BOT_TOKEN, '')).not.toContain(E2E_BOT_TOKEN);
    const purpose = await relayPurpose(h, link);
    expect(purpose).toContain('[redacted]');
    expect(purpose).not.toContain(E2E_BOT_TOKEN);
    await h.wallet.decline(link, h.keys.owner);
    const run = await pending;
    expect(run.stderr.join('')).not.toContain(E2E_BOT_TOKEN);
    expect(JSON.stringify(run.log)).not.toContain(E2E_BOT_TOKEN);
  });
});
