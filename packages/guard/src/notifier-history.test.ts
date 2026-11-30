// wallet-push, Requirement 6: the decision history line in Telegram.
import { describe, expect, it, vi } from 'vitest';
import type { Network } from './deps.js';
import { buildHistoryText } from './notifier.js';
import { askOwner, HISTORY_TIMEOUT_MS } from './owner-approval.js';
import { BINDING, CHALLENGE_ID, CONFIG, START } from './owner-approval-push.test-helpers.js';
import { createE2eHarness } from './e2e/harness.js';
import { ASSUME, waitForLink } from './e2e/fatigue-support.js';
import { createVirtualClock } from './testing/index.js';

const HISTORY = /^(✅ Approved|❌ Denied|⏳ No answer|⚠️ Stopped \(error\)): /;

describe('buildHistoryText', () => {
  it('gives one distinct plain line per Decision, with the purpose', () => {
    expect(buildHistoryText('approved', 'pay the shop')).toBe('✅ Approved: pay the shop');
    expect(buildHistoryText('denied', 'pay the shop')).toBe('❌ Denied: pay the shop');
    expect(buildHistoryText('no_answer', 'pay the shop')).toBe('⏳ No answer: pay the shop');
    expect(buildHistoryText('error', 'pay the shop')).toBe('⚠️ Stopped (error): pay the shop');
  });

  it('strips control characters and escapes hidden characters in the purpose', () => {
    const text = buildHistoryText('approved', 'a\u0000b\u202Ec\nd');
    expect(text).not.toMatch(/[\u0000\u202E]/);
    expect(text).toContain('Approved: ');
  });
});

describe('history line through askOwner', () => {
  it('sends the approved line after the Owner signs', async () => {
    const h = await createE2eHarness();
    h.respondWith(h.keys.owner);
    const run = await h.runGuard({ argv: ASSUME });
    expect(run.exitCode).toBe(0);
    await vi.waitFor(() => expect(h.telegram.history).toHaveLength(1));
    expect(h.telegram.history[0]?.text).toMatch(/^✅ Approved: /);
    expect(h.telegram.messages).toHaveLength(1);
  }, 60_000);

  it('sends the denied line after an explicit Deny', async () => {
    const h = await createE2eHarness();
    h.respondWith(undefined);
    const pending = h.runGuard({ argv: ASSUME });
    await h.wallet.decline(await waitForLink(h), h.keys.owner);
    const run = await pending;
    expect(run.exitCode).toBe(2);
    await vi.waitFor(() => expect(h.telegram.history).toHaveLength(1));
    expect(h.telegram.history[0]?.text).toMatch(/^❌ Denied: /);
  }, 60_000);

  it('sends the no answer line when nobody answers', async () => {
    const { net, history } = relayNet('ok');
    const clock = createVirtualClock(START, true);
    const result = await askOwner({ clock, net }, CONFIG, BINDING, { purpose: 'pay the shop', deadlineAt: START + 120_000 });
    expect(result.outcome).toMatchObject({ exit: 2, code: 'owner_no_answer' });
    await vi.waitFor(() => expect(history).toEqual(['⏳ No answer: pay the shop']));
  });

  it.each(['status', 'throw'] as const)('keeps the Decision unchanged when the history send fails (%s)', async (mode) => {
    const clock = () => createVirtualClock(START, true);
    const ok = relayNet('ok');
    const bad = relayNet(mode);
    const request = { purpose: 'pay the shop', deadlineAt: START + 120_000 };
    const expected = await askOwner({ clock: clock(), net: ok.net }, CONFIG, BINDING, request);
    const result = await askOwner({ clock: clock(), net: bad.net }, CONFIG, BINDING, request);
    await vi.waitFor(() => expect(bad.history).toHaveLength(1));
    expect(result).toEqual(expected);
  });

  it('labels a denial that is not a decline or no answer as Stopped (error)', async () => {
    const { net, history } = relayNet('ok', { badAnswer: true });
    const clock = createVirtualClock(START, true);
    const result = await askOwner({ clock, net }, CONFIG, BINDING, { purpose: 'pay the shop', deadlineAt: START + 120_000 });
    expect(result.outcome.exit).toBe(2);
    expect(result.outcome).not.toMatchObject({ code: 'owner_no_answer' });
    expect(history).toEqual(['⚠️ Stopped (error): pay the shop']);
  });

  it('waits for the history send but gives up after 3 s', async () => {
    const { net, history } = relayNet('hang');
    const clock = createVirtualClock(START, true);
    const result = await askOwner({ clock, net }, CONFIG, BINDING, { purpose: 'pay the shop', deadlineAt: START + 120_000 });
    expect(result.outcome).toMatchObject({ exit: 2, code: 'owner_no_answer' });
    expect(history).toHaveLength(1);
    expect(clock.sleeps).toContain(HISTORY_TIMEOUT_MS);
    expect(clock.now()).toBe(START + HISTORY_TIMEOUT_MS);
  });

  it('awaits a slow but finishing history send before returning', async () => {
    let finished = false;
    const base = relayNet('ok').net;
    const clock = createVirtualClock(START, true);
    const net: Network = {
      request: async (req) => {
        if (req.url.startsWith('https://api.telegram.org/') && /Denied|No answer/.test(req.body ?? '')) {
          await clock.sleep(1_000);
          finished = true;
        }
        return base.request(req);
      },
    };
    await askOwner({ clock, net }, CONFIG, BINDING, { purpose: 'pay the shop', deadlineAt: START + 120_000 });
    expect(finished).toBe(true);
  });

  it('sends no history line when the Challenge was never posted', async () => {
    const { net, history } = relayNet('ok', { postFails: true });
    const clock = createVirtualClock(START, true);
    const result = await askOwner({ clock, net }, CONFIG, BINDING, { purpose: 'pay the shop', deadlineAt: START + 120_000 });
    expect(result.outcome.exit).toBe(2);
    expect(history).toHaveLength(0);
  });
});

/** A Relay and Telegram stand-in where nobody answers. `mode` says how the history send behaves. */
function relayNet(mode: 'ok' | 'status' | 'throw' | 'hang', opts: { postFails?: boolean; badAnswer?: boolean } = {}) {
  const history: string[] = [];
  const net: Network = {
    request: async (req) => {
      if (req.method === 'POST' && req.url.endsWith('/v1/challenges')) {
        return opts.postFails === true
          ? { status: 500, body: '', headers: {} }
          : { status: 201, body: JSON.stringify({ id: CHALLENGE_ID }), headers: {} };
      }
      if (req.method === 'POST' && req.url.startsWith('https://api.telegram.org/')) {
        const text = (JSON.parse(req.body ?? '{}') as { text: string }).text;
        if (!HISTORY.test(text)) return { status: 200, body: '{}', headers: {} };
        history.push(text);
        if (mode === 'throw') throw new Error('network down');
        if (mode === 'hang') return new Promise(() => {});
        return { status: mode === 'status' ? 500 : 200, body: '{}', headers: {} };
      }
      if (opts.badAnswer === true && req.method === 'GET') return { status: 200, body: '{}', headers: {} };
      return { status: 410, body: '', headers: {} };
    },
  };
  return { net, history };
}
