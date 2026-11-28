// Preservation test for live-run finding 7: the notice body, the 20 s minimum and the shared deadline stay as they are.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { LoadedBinding } from './binding.js';
import type { GuardConfig } from './config/index.js';
import { MIN_BUDGET_SECONDS } from './core/budget.js';
import * as notifier from './notifier.js';
import { askOwner } from './owner-approval.js';
import { createVirtualClock } from './testing/clock.js';
import { createScriptedNetwork } from './testing/network.js';
import { escapeHidden, stripControls } from './wire/index.js';

const RUNS = { numRuns: 100 };

// Original body, kept as the oracle: controls removed, hidden characters escaped, no length cut, a newline, the link.
const oracleBody = (purpose: string, link: string): string => `${escapeHidden(stripControls(purpose))}\n${link}`;

// The prefix ends at the first "): ". It holds no purpose text, so the body is everything after it.
const bodyOf = (text: string): string => {
  const at = text.indexOf('): ');
  if (at < 0) throw new Error('notice prefix not found');
  return text.slice(at + 3);
};

// The third argument (window seconds) is ignored by the unfixed function and used by the fixed one.
const build = (purpose: string, link: string): string =>
  (notifier.buildApprovalText as (p: string, l: string, w?: number) => string)(purpose, link, 240);

const purposeArb = fc.oneof(
  fc.string({ maxLength: 300 }),
  fc.string({ unit: 'binary', maxLength: 300 }),
  fc.array(fc.constantFrom('a', ' ', '\n', '\t', '\u0000', '\u001b', '\u200b', '\u202e', '\u2066', '\ufeff', '\u00ad', 'é', '🎃', '[', ']'), { maxLength: 80 }).map((a) => a.join('')),
  fc.string({ minLength: 2001, maxLength: 2600 }),
);
const linkArb = fc.webUrl();

function setup(deadlineMs: number) {
  const clock = createVirtualClock();
  const net = createScriptedNetwork(clock);
  net.script('https://relay.test/v1/challenges', { status: 201, body: JSON.stringify({ id: 'a'.repeat(43) }) }, 'POST');
  net.script('https://api.telegram.org/bot', { status: 200, body: '{"ok":true}' });
  // A timeout drop (never a 204) so the virtual clock advances to the deadline.
  net.script('https://relay.test/v1/challenges/', { drop: 'timeout' }, 'GET');
  const config = {
    relayOrigin: 'https://relay.test',
    walletUrl: 'https://wallet.test',
    telegramBotToken: '123456:TOKEN',
    telegramChatId: '42',
    dev: false,
    retryCooldownSeconds: 300,
    denialBurst: 3,
  } as GuardConfig;
  const binding = { agentDid: 'did:jwk:x', ownerKey: {} } as unknown as LoadedBinding;
  const deadlineAt = clock.now() + deadlineMs;
  return { clock, net, config, binding, deadlineAt };
}

describe('approval notice preservation (finding 7)', () => {
  // Feature: live-run-findings, Property 11: Preservation - Notice body
  // **Validates: Requirements 3.7**
  it('Property 11: the part after the prefix equals the original body for any purpose and link', () => {
    fc.assert(
      fc.property(purposeArb, linkArb, (purpose, link) => {
        expect(bodyOf(build(purpose, link))).toBe(oracleBody(purpose, link));
      }),
      RUNS,
    );
  });

  it('keeps the whole purpose (no length cut) and escapes hidden characters', () => {
    const long = 'x'.repeat(5000);
    expect(bodyOf(build(long, 'https://w.test/#a'))).toBe(`${long}\nhttps://w.test/#a`);
    const text = build('pay\u202e 1\u0007', 'https://w.test/#a');
    expect(text).not.toContain('\u202e');
    expect(text).not.toContain('\u0007');
  });

  it('refuses to ask when less than the minimum budget remains, and sends nothing', async () => {
    const s = setup(MIN_BUDGET_SECONDS * 1000 - 1000);
    const result = await askOwner({ clock: s.clock, net: s.net }, s.config, s.binding, { purpose: 'p', deadlineAt: s.deadlineAt });
    expect(result.outcome).toEqual({ exit: 2, code: 'time_budget', names: undefined });
    expect(s.net.requests).toHaveLength(0);
  });

  it('asks when exactly the minimum budget remains, and the wait ends at the shared deadline', async () => {
    const s = setup(MIN_BUDGET_SECONDS * 1000);
    const start = s.clock.now();
    const result = await askOwner({ clock: s.clock, net: s.net }, s.config, s.binding, { purpose: 'p', deadlineAt: s.deadlineAt });
    expect(s.net.requests.some((r) => r.url.includes('api.telegram.org'))).toBe(true);
    expect(result.outcome).toMatchObject({ exit: 2, code: 'owner_no_answer' });
    expect(s.clock.now() - start).toBeLessThanOrEqual(MIN_BUDGET_SECONDS * 1000 + 50);
    expect(s.clock.now()).toBeGreaterThanOrEqual(s.deadlineAt);
  });

  it('a deadline shorter than the challenge lifetime stops the wait at the deadline', async () => {
    const s = setup(60_000);
    const result = await askOwner({ clock: s.clock, net: s.net }, s.config, s.binding, { purpose: 'p', deadlineAt: s.deadlineAt });
    expect(result.outcome).toMatchObject({ exit: 2, code: 'owner_no_answer' });
    expect(s.clock.now()).toBeGreaterThanOrEqual(s.deadlineAt);
    expect(s.clock.now()).toBeLessThanOrEqual(s.deadlineAt + 50);
  });
});
