// The ask path and the deadline, end to end: real x402 client, real Guard `askOwner`, real Seal verification.
import { parsePaymentPurpose } from '@trick-or-trust/guard/wire';
import { describe, expect, it } from 'vitest';
import { payErrorMessage } from './errors.js';
import { DAY_MS, NOW, ORIGIN, PAY_TO } from './testing/arbitraries.js';
import { challengeIdOf, createWorld, goodAccept, SHOP, SHOP_URL, type World } from './testing/world.js';
import type { PayError, PayResult } from './index.js';

async function pay(world: World, url: string = SHOP_URL): Promise<PayResult | PayError> {
  const out = await world.tool.pay(url);
  await world.tool.settled();
  return out;
}

const failed = (out: PayResult | PayError): string => (out.ok ? 'ok' : out.code);

describe('ask: no mandate', () => {
  it('approved: signs once, records one ledger entry with no mandate, sends no paid notice, changes nothing else', async () => {
    const world = await createWorld({ answer: 'approve' });
    const out = await pay(world);
    expect(out).toMatchObject({ ok: true, paid: true, payment: { amount: '10000', payTo: PAY_TO } });
    expect(world.signer.calls).toBe(1);
    expect(world.challenges).toHaveLength(1);
    expect(parsePaymentPurpose(world.challenges[0]?.purpose)).toMatchObject({
      origin: SHOP,
      payTo: PAY_TO,
      amount: 10_000,
      network: 'eip155:84532',
      reason: 'no_mandate',
    });
    expect(await world.ledger()).toEqual([{ at: NOW, amount: 10_000, mandateId: null }]);
    expect(world.mandatesFileText()).toBeUndefined();
    expect(await world.denials()).toEqual([]);
    // One Telegram message: the approval request. An owner-approved payment sends no paid notice.
    expect(world.telegram).toHaveLength(1);
    expect(world.telegram[0]).toContain('waiting for your signature');
    const lines = world.logLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ decision: 'allow', tool: 'pay_x402', challengeId: challengeIdOf(0), detail: { why: 'owner_approved', mandate: '' } });
  });

  it('the approval is single-use: the same payment again needs a new challenge and a new ledger entry', async () => {
    const world = await createWorld({ answer: 'approve' });
    await pay(world);
    await pay(world);
    expect(world.challenges).toHaveLength(2);
    expect(world.challenges[0]?.nonce).not.toBe(world.challenges[1]?.nonce);
    expect(world.signer.calls).toBe(2);
    expect((await world.ledger()).map((e) => e.amount)).toEqual([10_000, 10_000]);
    expect(world.logLines()).toHaveLength(2);
  });

  it.each([
    ['declined', 'decline', 'owner_declined'],
    ['signed by another key', 'attacker', 'signature_mismatch'],
    ['signed for another purpose', 'tampered', 'response_mismatch'],
    ['a forged answer', 'garbage', 'signature_mismatch'],
  ] as const)('%s: denied, nothing signed, the cooldown starts', async (_name, answer, code) => {
    const world = await createWorld({ answer });
    const out = await pay(world);
    expect(failed(out)).toBe(code);
    expect(out).toEqual({ ok: false, code, message: payErrorMessage(code) });
    expect(world.signer.calls).toBe(0);
    expect(await world.ledger()).toEqual([]);
    expect(await world.denials()).toHaveLength(1);
    expect(world.logLines()).toHaveLength(1);
    expect(world.logLines()[0]).toMatchObject({ decision: 'deny', challengeId: challengeIdOf(0), detail: { why: code } });
    // The same payment again is refused at once, without asking the Owner.
    world.setAnswer('approve');
    expect(failed(await pay(world))).toBe('retry_cooldown');
    expect(world.challenges).toHaveLength(1);
    expect(world.signer.calls).toBe(0);
  });

  it('an expired answer is denied and starts the cooldown', async () => {
    const world = await createWorld({ answer: 'expired' });
    expect(failed(await pay(world))).toBe('response_expired');
    expect(world.signer.calls).toBe(0);
    expect(await world.denials()).toHaveLength(1);
  });

  it('no answer before the deadline: owner_no_answer, nothing signed, cooldown starts', async () => {
    const world = await createWorld({ answer: 'none', env: { TTT_PAY_APPROVAL_SECONDS: '60' } });
    expect(failed(await pay(world))).toBe('owner_no_answer');
    expect(world.signer.calls).toBe(0);
    expect(await world.denials()).toHaveLength(1);
    expect(world.clock.now()).toBeLessThan(NOW + 66_000);
  });

  it('a burst of denied approvals pauses every ask for the same cooldown window', async () => {
    const world = await createWorld({ answer: 'decline' });
    for (const amount of ['10001', '10002', '10003']) {
      const asked = await createAsk(world, amount);
      expect(asked).toBe('owner_declined');
    }
    expect(await world.denials()).toHaveLength(3);
    expect(await createAsk(world, '10004')).toBe('owner_paused');
    expect(world.challenges).toHaveLength(3);
  });

  it('a Relay that refuses the challenge is a denial that does not start a cooldown', async () => {
    const world = await createWorld({ answer: 'unavailable' });
    expect(failed(await pay(world))).toBe('relay_rejected');
    expect(await world.denials()).toEqual([]);
    expect(world.signer.calls).toBe(0);
  });

  it('missing owner settings: denied with config_missing, nothing posted, nothing recorded', async () => {
    const world = await createWorld({ ownerSettings: false });
    expect(failed(await pay(world))).toBe('config_missing');
    expect(world.relayRequests).toEqual([]);
    expect(await world.denials()).toEqual([]);
    expect(world.signer.calls).toBe(0);
  });

  it('under 20 seconds of deadline: time_budget', async () => {
    const world = await createWorld({ env: { TTT_PAY_APPROVAL_SECONDS: '15' } });
    expect(failed(await pay(world))).toBe('time_budget');
    expect(world.relayRequests).toEqual([]);
  });

  it('a purpose that does not fit 256 characters is a denial and no field is cut', async () => {
    const world = await createWorld({});
    const longOrigin = `https://${'a'.repeat(60)}.${'b'.repeat(45)}.example`;
    expect(failed(await world.tool.pay(`${longOrigin}/paid`))).toBe('purpose_too_long');
    expect(world.relayRequests).toEqual([]);
    expect(world.signer.calls).toBe(0);
    expect(await world.denials()).toEqual([]);
  });

  it('an approval whose ledger entry cannot be written is denied: nothing is signed', async () => {
    const world = await createWorld({ answer: 'approve' });
    let armed = false;
    world.fs.failWhen((operation, path) => armed && operation === 'write' && path.endsWith('payment-spend.json'));
    world.setAnswer('approve');
    // Arm the failure once the Owner has answered (the Relay poll is the last network step before the write).
    const original = world.deps.net.request.bind(world.deps.net);
    (world.deps.net as { request: typeof original }).request = async (req) => {
      const res = await original(req);
      if (req.method === 'GET') armed = true;
      return res;
    };
    expect(failed(await pay(world))).toBe('ledger_unreadable');
    expect(world.signer.calls).toBe(0);
  });
});

async function createAsk(world: World, amount: string): Promise<string> {
  const rebuilt = await world.tool.pay(`${SHOP_URL}?amount=${amount}`);
  return failed(rebuilt);
}

describe('ask: over a limit', () => {
  it('over the per-payment limit: approved once, counted on the mandate, limits and the store unchanged', async () => {
    const world = await createWorld({ answer: 'approve', mandates: [{ maxAmountPerPayment: 5_000, maxAmountPerDay: 200_000 }], seller: { accepts: [goodAccept({ amount: '10000' })] } });
    const before = world.mandatesFileText();
    expect((await pay(world)).ok).toBe(true);
    expect(parsePaymentPurpose(world.challenges[0]?.purpose)?.reason).toBe('over_payment_limit');
    expect(await world.ledger()).toEqual([{ at: NOW, amount: 10_000, mandateId: world.mandateIds[0] }]);
    expect(world.mandatesFileText()).toBe(before);
    expect(world.telegram.filter((t) => t.startsWith('Paid'))).toEqual([]);
    expect(world.signer.calls).toBe(1);
  });

  it('over the daily limit: asks with over_daily_limit', async () => {
    const world = await createWorld({ answer: 'decline', mandates: [{ maxAmountPerPayment: 12_000, maxAmountPerDay: 15_000 }] });
    expect((await pay(world)).ok).toBe(true);
    expect(await createAsk(world, '6000')).toBe('owner_declined');
    expect(parsePaymentPurpose(world.challenges[0]?.purpose)?.reason).toBe('over_daily_limit');
    expect(world.signer.calls).toBe(1);
  });

  it('outside the date window of the mandate: asks with no_mandate', async () => {
    const world = await createWorld({ answer: 'decline', mandates: [{ notBefore: NOW + DAY_MS, notAfter: NOW + 3 * DAY_MS }] });
    expect(failed(await pay(world))).toBe('owner_declined');
    expect(parsePaymentPurpose(world.challenges[0]?.purpose)?.reason).toBe('no_mandate');
  });

  it('parallel payments never pass the daily limit: the rest are asked and declined', async () => {
    const world = await createWorld({ answer: 'decline', mandates: [{ maxAmountPerPayment: 20_000, maxAmountPerDay: 20_000 }], env: { TTT_GUARD_DENIAL_BURST: '20' } });
    const amounts = [10_000, 9000, 10_001, 10_002];
    const results = await Promise.all(amounts.map((n) => world.tool.pay(`${ORIGIN}/paid?amount=${n}`)));
    await world.tool.settled();
    const paid = results.filter((r) => r.ok).length;
    expect(paid).toBeGreaterThanOrEqual(1);
    expect(world.signer.calls).toBe(paid);
    expect(results.filter((r) => !r.ok).every((r) => failed(r) === 'owner_declined')).toBe(true);
    const total = (await world.ledger()).reduce((sum, e) => sum + e.amount, 0);
    expect(total).toBeLessThanOrEqual(20_000);
  });
});

describe('the whole payment runs inside the deadline', () => {
  it('a seller that never answers ends with timeout, nothing signed', async () => {
    const world = await createWorld({ seller: { hang: true }, mandates: [{}] });
    const running = world.tool.pay(SHOP_URL);
    await world.clock.advance(world.config.deadlineSeconds * 1000 + 6000);
    const out = await running;
    expect(failed(out)).toBe('timeout');
    expect(world.signer.calls).toBe(0);
  });

  it('a Relay that never answers ends with timeout; a late approval is not recorded or signed', async () => {
    const world = await createWorld({ answer: 'hang' });
    const running = world.tool.pay(SHOP_URL);
    await world.clock.advance(world.config.deadlineSeconds * 1000 + 6000);
    expect(failed(await running)).toBe('timeout');
    expect(world.signer.calls).toBe(0);
    expect(await world.ledger()).toEqual([]);
    expect(world.logLines()).toHaveLength(1);
    expect(world.logLines()[0]).toMatchObject({ decision: 'deny', detail: { why: 'timeout' } });
  });
});
