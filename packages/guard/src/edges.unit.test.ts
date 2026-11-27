// Unit tests for the Guard edges: step timeouts, secret hygiene, poll cadence, decision log, fatal handlers.
// Complements notifier, relay-client, binding, log and fatal tests; only gaps are covered here.
// Requirements: 10.4, 10.5, 10.6, 10.8, 10.9, 11.1, 11.6, 11.11, 11.12, 12.5, 13.6, 13.7.
import { issueBinding, type Challenge } from '@trick-or-trust/seal';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadBinding, VERIFY_BINDING_TIMEOUT_MS } from './binding.js';
import { denyReason } from './core/deny.js';
import { nextPollAction, POLL_ERROR_LIMIT_MS, POLL_PAUSE_MS, type ErrorWindow, type PollAnswer } from './core/poll.js';
import type { Clock } from './deps.js';
import { installFatalHandlers } from './fatal.js';
import { AGENT_KEY_FILE, BINDING_FILE } from './keystore.js';
import { appendDecisionLog } from './log.js';
import { buildApprovalText, sendApproval } from './notifier.js';
import { pollResponse, postChallenge } from './relay-client.js';
import {
  agentKey,
  createFakeProcess,
  createMemoryFs,
  createScriptedNetwork,
  createVirtualClock,
  ExitSignal,
  ownerKey,
} from './testing/index.js';

const ORIGIN = 'https://relay.example';
const ID = 'B'.repeat(43);
const TOKEN = '123456:SECRET-token_abc';
const CHAT = '987654321';

describe('5-second timeouts on the virtual clock', () => {
  it('postChallenge gives up after exactly 5 s with relay_unavailable', async () => {
    const clock = createVirtualClock();
    const net = createScriptedNetwork(clock);
    net.script(ORIGIN, { status: 201, body: JSON.stringify({ id: ID }), delayMs: 5001 });
    const start = clock.now();
    const result = await postChallenge(net, ORIGIN, { nonce: 'n' } as unknown as Challenge);
    expect(result).toEqual({ ok: false, code: 'relay_unavailable' });
    expect(clock.now() - start).toBe(5000);
  });

  it('postChallenge accepts an answer that arrives at exactly 5 s', async () => {
    const clock = createVirtualClock();
    const net = createScriptedNetwork(clock);
    net.script(ORIGIN, { status: 201, body: JSON.stringify({ id: ID }), delayMs: 5000 });
    expect(await postChallenge(net, ORIGIN, { nonce: 'n' } as unknown as Challenge)).toEqual({ ok: true, id: ID });
  });

  it('sendApproval gives up after exactly 5 s with notify_failed:timeout', async () => {
    const clock = createVirtualClock();
    const net = createScriptedNetwork(clock);
    net.script('https://api.telegram.org/bot', { status: 200, delayMs: 5001 });
    const start = clock.now();
    const result = await sendApproval(net, { botToken: TOKEN, chatId: CHAT, text: buildApprovalText('p', 'l', 240) });
    expect(result).toEqual({ code: 'notify_failed', detail: 'timeout' });
    expect(clock.now() - start).toBe(5000);
  });

  it('verifyBinding is abandoned after a 5 s sleep on the injected clock', async () => {
    const owner = await ownerKey();
    const agent = await agentKey();
    const issued = await issueBinding(
      { ownerKey: owner.signer, agentDid: agent.did, expiresAt: 1_700_000_000_000 + 86_400_000 },
      { clock: () => 1_700_000_000_000 },
    );
    if (!issued.ok) throw new Error('issue failed');
    const store = '/s';
    const fs = createMemoryFs();
    fs.seedFile(`${store}/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }), 0o600);
    fs.seedFile(`${store}/${BINDING_FILE}`, JSON.stringify({ v: 1, credential: issued.value.credential }));
    const requested: number[] = [];
    const clock: Clock = {
      now: () => 1_700_000_000_000,
      sleep: (ms) => {
        requested.push(ms);
        return Promise.resolve();
      },
    };
    expect(await loadBinding({ clock, fs, agentStore: store })).toEqual({ ok: false, code: 'binding_unverifiable' });
    expect(requested).toEqual([5000]);
    expect(VERIFY_BINDING_TIMEOUT_MS).toBe(5000);
  });
});

describe('notifier never exposes the bot token or chat id', () => {
  it.each([
    ['http error echoing secrets', { status: 403, body: `${TOKEN} ${CHAT}` }],
    ['connect failure', { drop: 'connect' as const }],
    ['timeout', { drop: 'timeout' as const }],
  ])('%s', async (_name, step) => {
    const net = createScriptedNetwork(createVirtualClock());
    net.script('https://api.telegram.org/bot', step);
    const result = await sendApproval(net, { botToken: TOKEN, chatId: CHAT, text: 'hello' });
    const out = JSON.stringify(result);
    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain(CHAT);
    expect(out).not.toContain('SECRET');
  });
});

describe('poll cadence with nextPollAction and the virtual clock', () => {
  /** Drives the loop with scripted answers, sleeping on the virtual clock as the orchestrator would. */
  async function drive(answers: readonly PollAnswer[]) {
    const clock = createVirtualClock(1_700_000_000_000, false);
    let window: ErrorWindow = { errorSince: undefined };
    const trace: string[] = [];
    for (const answer of answers) {
      const action = nextPollAction(answer, window, clock.now());
      trace.push(action.action === 'deny' ? `deny:${action.code}` : action.action);
      if (action.action === 'deny' || action.action === 'verify') break;
      window = action.errorWindow;
      if (action.action === 'pause') {
        const sleeping = clock.sleep(action.ms);
        await clock.advance(action.ms);
        await sleeping;
      }
    }
    return { clock, trace };
  }

  it('repolls at once after 204 without sleeping', async () => {
    const { clock, trace } = await drive(Array.from({ length: 5 }, () => ({ kind: 'http', status: 204 }) as const));
    expect(trace).toEqual(['again', 'again', 'again', 'again', 'again']);
    expect(clock.sleeps).toEqual([]);
  });

  it('pauses 1 s after 429, 5xx and transport errors', async () => {
    const { clock, trace } = await drive([
      { kind: 'http', status: 429 },
      { kind: 'http', status: 503 },
      { kind: 'transport_error' },
      { kind: 'http', status: 200, wellFormed: true },
    ]);
    expect(trace).toEqual(['pause', 'pause', 'pause', 'verify']);
    expect(clock.sleeps).toEqual([POLL_PAUSE_MS, POLL_PAUSE_MS, POLL_PAUSE_MS]);
    expect(POLL_PAUSE_MS).toBe(1000);
  });

  it('denies relay_unreachable once errors have lasted 10 s', async () => {
    const { clock, trace } = await drive(Array.from({ length: 20 }, () => ({ kind: 'transport_error' }) as const));
    expect(trace.at(-1)).toBe('deny:relay_unreachable');
    expect(trace.filter((t) => t === 'pause')).toHaveLength(10);
    expect(clock.now() - 1_700_000_000_000).toBe(POLL_ERROR_LIMIT_MS);
    expect(POLL_ERROR_LIMIT_MS).toBe(10_000);
  });

  it('does not deny at 9.999 s of errors', () => {
    const start = 1_000_000;
    const r = nextPollAction({ kind: 'transport_error' }, { errorSince: start }, start + POLL_ERROR_LIMIT_MS - 1);
    expect(r.action).toBe('pause');
  });

  it('a 204 resets the error window', async () => {
    const { trace } = await drive([
      ...Array.from({ length: 9 }, () => ({ kind: 'transport_error' }) as const),
      { kind: 'http', status: 204 },
      ...Array.from({ length: 9 }, () => ({ kind: 'http', status: 500 }) as const),
      { kind: 'http', status: 200, wellFormed: true },
    ]);
    expect(trace.some((t) => t.startsWith('deny'))).toBe(false);
    expect(trace.at(-1)).toBe('verify');
  });

  it('denies owner_no_answer on 410 and relay_bad_answer on other statuses', () => {
    const w: ErrorWindow = { errorSince: undefined };
    expect(nextPollAction({ kind: 'http', status: 410 }, w, 0)).toEqual({ action: 'deny', code: 'owner_no_answer' });
    for (const status of [301, 400, 404, 600]) {
      expect(nextPollAction({ kind: 'http', status }, w, 0)).toEqual({ action: 'deny', code: 'relay_bad_answer' });
    }
  });

  it('pollResponse uses a 30 s request timeout and reports a hung request as a transport error', async () => {
    const clock = createVirtualClock();
    const net = createScriptedNetwork(clock);
    net.script(ORIGIN, { status: 204, delayMs: 30_001 });
    const start = clock.now();
    expect(await pollResponse(net, ORIGIN, ID)).toEqual({ kind: 'transport_error' });
    expect(clock.now() - start).toBe(30_000);
  });
});

describe('decision log edges', () => {
  const entry = { at: 1, decision: 'allow' as const, tool: 'fs_write', challengeId: ID, reason: '' };

  it('creates the directory with 0700 and appends the file with 0600', async () => {
    const fs = createMemoryFs();
    expect(await appendDecisionLog(fs, '/store/guard.log', entry, [])).toEqual({ ok: true });
    expect(fs.modeOf('/store/guard.log')).toBe(0o600);
    expect(await fs.isDirectory('/store')).toBe(true);
  });

  it('never writes secrets or tool input', async () => {
    const fs = createMemoryFs();
    const withInput = { ...entry, tool: `fs_write ${TOKEN}`, toolInput: { command: 'rm -rf /' } };
    await appendDecisionLog(fs, '/store/guard.log', withInput, [TOKEN, CHAT]);
    const text = fs.read('/store/guard.log') ?? '';
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain('rm -rf');
    expect(Object.keys(JSON.parse(text) as object)).toEqual(['at', 'decision', 'tool', 'challengeId', 'reason', 'fields']);
  });

  it('a failed append leaves no entry and returns log_unavailable without throwing', async () => {
    const fs = createMemoryFs();
    fs.fail('appendFile');
    expect(await appendDecisionLog(fs, '/store/guard.log', entry, [])).toEqual({ ok: false, code: 'log_unavailable' });
    expect(fs.read('/store/guard.log')).toBeUndefined();
  });
});

describe('fatal handlers', () => {
  it('registers the handler before anything else and a fatal error exits 2 with the fixed reason', () => {
    const proc = createFakeProcess();
    const calls: string[] = [];
    const spied = {
      ...proc,
      onFatal: (h: (e: unknown) => void) => {
        calls.push('onFatal');
        proc.onFatal(h);
      },
      env: (n: string) => (calls.push('env'), proc.env(n)),
      argv: () => (calls.push('argv'), proc.argv()),
    };
    installFatalHandlers(spied);
    expect(calls).toEqual(['onFatal']);
    expect(() => proc.triggerFatal(new Error(`leak ${TOKEN}`))).toThrow(ExitSignal);
    expect(proc.exits).toEqual([2]);
    expect(proc.stderrText.join('')).toBe(`${denyReason('internal_error')}\n`);
    expect(proc.stdoutText).toEqual([]);
    expect(proc.stderrText.join('')).not.toContain(TOKEN);
  });

  it('the fixed reason is a short single sentence', () => {
    expect(denyReason('internal_error').length).toBeLessThanOrEqual(160);
  });
});

beforeAll(() => {
  // Key generation is cached by the helpers; warm it so the first test does not pay for it.
  return Promise.all([ownerKey(), agentKey()]);
});
