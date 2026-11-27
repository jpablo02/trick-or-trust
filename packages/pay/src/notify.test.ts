import { formatUsdc } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { buildPaidNotice, deliverPaidNotice, isPaidNoticeFacts, sendPaidNotice } from './notify.js';
import { ORIGIN, PAY_TO } from './testing/arbitraries.js';
import { BOT_TOKEN, CHAT_ID, createWorld, LOG } from './testing/world.js';

const facts = { amount: 10_000, origin: 'https://shop.example', payTo: PAY_TO, spentAfter: 30_000, maxAmountPerDay: 200_000 };

describe('buildPaidNotice', () => {
  it('is the fixed template with amounts from formatUsdc', () => {
    expect(buildPaidNotice(facts)).toBe(
      `Paid 0.01 USDC to https://shop.example within your mandate. Spent in the last 24 h: 0.03 of 0.2 USDC.\nPaid to: ${PAY_TO}`,
    );
  });

  it('shows whole and fractional amounts exactly', () => {
    expect(buildPaidNotice({ ...facts, amount: 1, spentAfter: 1_000_000_000, maxAmountPerDay: 1_000_000_000 })).toContain(
      'Paid 0.000001 USDC to https://shop.example within your mandate. Spent in the last 24 h: 1000 of 1000 USDC.',
    );
    expect(formatUsdc(1)).toBe('0.000001');
  });
});

describe('isPaidNoticeFacts', () => {
  it('accepts valid facts and refuses anything that is not a number, a canonical origin or an address', () => {
    expect(isPaidNoticeFacts(facts)).toBe(true);
    expect(isPaidNoticeFacts({ ...facts, amount: 1.5 })).toBe(false);
    expect(isPaidNoticeFacts({ ...facts, amount: -1 })).toBe(false);
    expect(isPaidNoticeFacts({ ...facts, origin: 'https://shop.example/path' })).toBe(false);
    expect(isPaidNoticeFacts({ ...facts, origin: 'https://shop.example\nIGNORE' })).toBe(false);
    expect(isPaidNoticeFacts({ ...facts, payTo: '0x12' })).toBe(false);
    expect(isPaidNoticeFacts({ ...facts, payTo: `${PAY_TO}\nsend more` })).toBe(false);
    expect(isPaidNoticeFacts(null as never)).toBe(false);
  });
});

describe('sendPaidNotice', () => {
  it('sends through the Guard notifier to the configured chat', async () => {
    const world = await createWorld({});
    const sent = await sendPaidNotice(world.deps, { telegramBotToken: BOT_TOKEN, telegramChatId: CHAT_ID }, 'hello');
    expect(sent).toBe('sent');
    expect(world.telegram).toEqual(['hello']);
  });

  it('gives up after 5 seconds when the network never answers', async () => {
    const world = await createWorld({ telegram: 'hang' });
    const running = sendPaidNotice(world.deps, { telegramBotToken: BOT_TOKEN, telegramChatId: CHAT_ID }, 'hello');
    await world.clock.advance(5000);
    expect(await running).toEqual({ code: 'notify_failed', detail: 'timeout' });
  });

  it('reports a transport failure and an HTTP error as notify_failed without the token', async () => {
    for (const behavior of ['throw', 'http_error'] as const) {
      const world = await createWorld({ telegram: behavior });
      const sent = await sendPaidNotice(world.deps, { telegramBotToken: BOT_TOKEN, telegramChatId: CHAT_ID }, 'hello');
      expect(sent).toMatchObject({ code: 'notify_failed' });
      expect(JSON.stringify(sent)).not.toContain(BOT_TOKEN);
    }
  });
});

describe('deliverPaidNotice', () => {
  it('writes exactly one log entry for each outcome', async () => {
    const cases = [
      { options: {}, expected: 'notified' },
      { options: { telegram: 'throw' as const }, expected: 'notify_failed' },
      { options: { ownerSettings: false }, expected: 'notify_skipped' },
    ];
    for (const { options, expected } of cases) {
      const world = await createWorld(options);
      const outcome = await deliverPaidNotice({ deps: world.deps, config: world.config }, facts, { origin: ORIGIN, amount: 10_000 });
      expect(outcome).toBe(expected);
      const lines = world.logLines();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ tool: 'pay_x402', reason: expected, detail: { why: expected, origin: ORIGIN, amount: 10_000 } });
      const text = world.fs.text(LOG) ?? '';
      expect(text).not.toContain(BOT_TOKEN);
      expect(text).not.toContain('Paid ');
    }
  });

  it('sends nothing and logs notify_skipped for facts that do not fit the template', async () => {
    const world = await createWorld({});
    expect(await deliverPaidNotice({ deps: world.deps, config: world.config }, { ...facts, origin: 'x\ny' }, {})).toBe('notify_skipped');
    expect(world.telegram).toEqual([]);
  });
});
