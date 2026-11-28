// Exploration test for live-run finding 7: the approval notice must show the real remaining window.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { LoadedBinding } from './binding.js';
import type { GuardConfig } from './config/index.js';
import * as notifier from './notifier.js';
import { askOwner } from './owner-approval.js';
import { createVirtualClock } from './testing/clock.js';
import { createScriptedNetwork } from './testing/network.js';

const RUNS = { numRuns: 100 };

// Resolved at run time so the file loads (and fails on the assertions) on unfixed code.
const format = (seconds: number): string => {
  const fn = (notifier as Record<string, unknown>).formatApprovalWindow;
  if (typeof fn !== 'function') throw new Error('formatApprovalWindow is not exported');
  return (fn as (s: number) => string)(seconds);
};

function parse(text: string): { value: number; unit: 'min' | 's' } {
  const m = /^about (\d+) (min|s)$/.exec(text);
  if (m === null) throw new Error(`unexpected format: ${text}`);
  return { value: Number(m[1]), unit: m[2] as 'min' | 's' };
}

describe('approval window (finding 7)', () => {
  // Feature: live-run-findings, Property 10: The notice never claims more time than remains
  // **Validates: Requirements 2.7**
  it('Property 10: shown time never exceeds the window, is within 10 s of it, minutes only for multiples of 60', () => {
    fc.assert(
      fc.property(fc.integer({ min: 20, max: 600 }), (window) => {
        const { value, unit } = parse(format(window));
        const d = unit === 'min' ? value * 60 : value;
        if (d > window || window - d >= 10) return false;
        return unit === 'min' ? d % 60 === 0 : d % 60 !== 0;
      }),
      RUNS,
    );
  });

  it('formatApprovalWindow table', () => {
    expect(format(240)).toBe('about 4 min');
    expect(format(239)).toBe('about 230 s');
    expect(format(170)).toBe('about 170 s');
    expect(format(60)).toBe('about 1 min');
    expect(format(25)).toBe('about 20 s');
    expect(format(20)).toBe('about 20 s');
    expect(format(Number.NaN)).toBe('about 0 s');
    expect(format(Number.POSITIVE_INFINITY)).toBe('about 0 s');
    expect(format(-5)).toBe('about 0 s');
  });

  it('the real window (min of challenge expiry and deadline) reaches the Telegram notice', async () => {
    const clock = createVirtualClock();
    const net = createScriptedNetwork(clock);
    net.script('https://relay.test/v1/challenges', { status: 201, body: JSON.stringify({ id: 'a'.repeat(43) }) }, 'POST');
    net.script('https://api.telegram.org/bot', { status: 200, body: '{"ok":true}' });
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
    await askOwner({ clock, net }, config, binding, { purpose: 'p', deadlineAt: clock.now() + 170_000 });
    const sent = net.requests.find((r) => r.url.includes('api.telegram.org'));
    expect(sent?.body ?? '').toContain('about 170 s');
  });
});
