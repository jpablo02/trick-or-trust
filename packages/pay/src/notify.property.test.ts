import fc from 'fast-check';
import { formatUsdc } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { buildPaidNotice, type PaidNoticeFacts } from './notify.js';
import { goodAccept, createWorld, BOT_TOKEN, CHAT_ID, LOG, type SellerScript, type TelegramBehavior } from './testing/world.js';
import { addressArb } from './testing/arbitraries.js';

const RUNS = { numRuns: 100 };
const unitsArb = fc.integer({ min: 0, max: 1_000_000_000 });
const originArb = fc
  .tuple(fc.constantFrom('https', 'http'), fc.stringMatching(/^[a-z][a-z0-9]{0,12}$/), fc.constantFrom('.example', '.test', '.org'), fc.option(fc.integer({ min: 1025, max: 65535 }), { nil: undefined }))
  .map(([scheme, host, tld, port]) => new URL(`${scheme}://${host}${tld}${port === undefined ? '' : `:${port}`}`).origin);
const factsArb: fc.Arbitrary<PaidNoticeFacts> = fc.record({ amount: unitsArb, origin: originArb, payTo: addressArb, spentAfter: unitsArb, maxAmountPerDay: unitsArb });
// Text a hostile seller or agent could supply: it must never reach the notice.
const hostile = fc.stringMatching(/^[A-Za-z0-9 !#$%&()*+,./:;<=>?@^_~-]{12,60}$/).map((s) => `EVIL<${s}>`);

describe('Feature: agent-payments, Property 27: paid notice from facts only', () => {
  it('equals the fixed template over the five facts and holds none of the injected strings', () => {
    fc.assert(
      fc.property(factsArb, hostile, hostile, hostile, hostile, (facts, body, header, txHash, path) => {
        const noisy = { ...facts, body, headers: { 'x-evil': header }, settlement: { transaction: txHash, network: header }, path, query: body, agent: path };
        const notice = buildPaidNotice(noisy);
        const expected = `Paid ${formatUsdc(facts.amount)} USDC to ${facts.origin} within your mandate. Spent in the last 24 h: ${formatUsdc(facts.spentAfter)} of ${formatUsdc(facts.maxAmountPerDay)} USDC.\nPaid to: ${facts.payTo}`;
        expect(notice).toBe(expected);
        expect(buildPaidNotice(facts)).toBe(expected);
        for (const injected of [body, header, txHash, path]) expect(notice).not.toContain(injected);
      }),
      RUNS,
    );
  });

  it('with a real payment, no seller text, header, hash or URL path reaches the Telegram message', async () => {
    await fc.assert(
      fc.asyncProperty(hostile, hostile, hostile, async (body, header, segment) => {
        const world = await createWorld({ mandates: [{}], seller: { body, extraHeaders: { 'x-evil': header }, unpaidBody: body } });
        const out = await world.tool.pay(`https://shop.example/${segment.replace(/[^A-Za-z0-9]/g, '')}/paid?q=${encodeURIComponent(header)}`);
        await world.tool.settled();
        expect(out.ok).toBe(true);
        const message = world.telegram.join('\n');
        expect(message).toContain('Paid 0.01 USDC to https://shop.example within your mandate.');
        for (const injected of [body, header, segment, 'ab'.repeat(32)]) expect(message).not.toContain(injected);
      }),
      { numRuns: 100 },
    );
  });
});

type Scenario = 'allow' | 'approved' | 'denied' | 'unsettled' | 'server_error';
const SCENARIOS: readonly Scenario[] = ['allow', 'approved', 'denied', 'unsettled', 'server_error'];
const OUTCOMES = ['sent', 'http_error', 'throw', 'hang', 'missing'] as const;
type Outcome = (typeof OUTCOMES)[number];

async function run(scenario: Scenario, outcome: Outcome) {
  const seller: SellerScript =
    scenario === 'unsettled' ? { settlement: 'failed' } : scenario === 'server_error' ? { paidStatus: 500, settlement: 'missing' } : scenario === 'denied' ? { accepts: [goodAccept({ amount: '-1' })] } : {};
  const world = await createWorld({
    mandates: scenario === 'approved' || scenario === 'denied' ? [] : [{}],
    answer: 'approve',
    ownerSettings: outcome !== 'missing',
    telegram: (outcome === 'sent' ? 'ok' : outcome === 'missing' ? 'ok' : outcome) as TelegramBehavior,
    seller,
  });
  const mandatesBefore = world.mandatesFileText();
  const started = Date.now();
  const out = await world.tool.pay('https://shop.example/paid');
  const waited = Date.now() - started;
  const ledger = (await world.ledger()).map((e) => ({ ...e, mandateId: e.mandateId === null ? null : 'm' }));
  const mandatesUnchanged = world.mandatesFileText() === mandatesBefore;
  await world.clock.advance(5000);
  await world.tool.settled();
  return { world, out, ledger, mandatesUnchanged, waited };
}

describe('Feature: agent-payments, Property 28: notification never changes the payment', () => {
  it('for any send outcome the result, the ledger and the mandates are the same; one log entry; no token or chat id', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...OUTCOMES), async (outcome) => {
        const base = await run('allow', 'sent');
        const other = await run('allow', outcome);
        expect(JSON.stringify(other.out)).toBe(JSON.stringify(base.out));
        expect(other.ledger).toEqual(base.ledger);
        expect(other.mandatesUnchanged).toBe(true);
        expect(base.mandatesUnchanged).toBe(true);
        const notices = other.world.logLines().filter((l) => ['notified', 'notify_failed', 'notify_skipped'].includes(String(l['reason'])));
        const expected = outcome === 'sent' ? 'notified' : outcome === 'missing' ? 'notify_skipped' : 'notify_failed';
        expect(notices).toHaveLength(1);
        expect(notices[0]?.['reason']).toBe(expected);
        const text = other.world.fs.text(LOG) ?? '';
        expect(text).not.toContain(BOT_TOKEN);
        expect(text).not.toContain(CHAT_ID);
        expect(text).not.toContain('Paid ');
        // The result does not wait for the send: a hanging send (5 s limit on the virtual clock) did not delay it.
        expect(other.waited).toBeLessThan(2000);
      }),
      RUNS,
    );
  });

  it('a notice is sent only for a settled payment inside a mandate: never approved, denied, unsettled or failed', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...SCENARIOS), async (scenario) => {
        const { world, out } = await run(scenario, 'sent');
        const notices = world.logLines().filter((l) => ['notified', 'notify_failed', 'notify_skipped'].includes(String(l['reason'])));
        const paidTexts = world.telegram.filter((t) => t.startsWith('Paid'));
        if (scenario === 'allow') {
          expect(out.ok).toBe(true);
          expect(notices).toHaveLength(1);
          expect(paidTexts).toHaveLength(1);
        } else {
          expect(notices).toHaveLength(0);
          expect(paidTexts).toHaveLength(0);
        }
        // Exactly one decision entry for every payment attempt, whatever the scenario.
        expect(world.logLines().filter((l) => l['tool'] === 'pay_x402' && !['notified', 'notify_failed', 'notify_skipped'].includes(String(l['reason'])))).toHaveLength(1);
      }),
      RUNS,
    );
  });
});
