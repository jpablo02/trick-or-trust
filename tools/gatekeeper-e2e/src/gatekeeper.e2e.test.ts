// End to end: the Lab Library and its Gatekeeper, the Registry and the pay tool, in one process, with a fake facilitator
// and a fake clock (gatekeeper spec, task 9.1). Requirements 6.1, 6.12, 8.3, 12.5, 17.10, 19.4, 22.14, 22.15.
// The facilitator spy counts every `verify` and `settle`: a rejection must leave both counters where they were.
import { afterEach, describe, expect, it } from 'vitest';
import type { PayError, PayResult } from '@trick-or-trust/pay';
import {
  DEMO_LIMITS,
  LIBRARY,
  NOTEBOOK_PATH,
  NOTEBOOK_PRICE,
  OTHER_PAGE_PATH,
  OTHER_PAYER,
  PAGE_PATH,
  PAGE_PRICE,
  PLAIN,
  REGISTRY,
  createWorld,
  tttHeaderNames,
  withPayer,
  withoutHeader,
} from './world.js';
import type { World } from './world.js';

const worlds: World[] = [];

/** A world where the Owner's Wallet already published its first (empty) list, as it does on the first mandate delivery. */
async function openWorld(): Promise<{ world: World; firstList: string }> {
  const world = await createWorld();
  worlds.push(world);
  const first = await world.publish([], 1);
  expect(first.status).toBe(204);
  return { world, firstList: first.jws };
}

afterEach(async () => {
  for (const world of worlds.splice(0)) await world.close();
});

const url = (path: string): string => `${LIBRARY}${path}`;

function paid(out: unknown): PayResult {
  const result = out as PayResult;
  // The code is a fixed word of the closed list, never a secret: show it when the purchase failed.
  if (!result.ok) expect(JSON.stringify({ code: (out as PayError).code, rejection: (out as PayError).rejection })).toBe('paid');
  expect(result).toMatchObject({ ok: true, paid: true });
  return result;
}

function rejected(out: unknown): PayError {
  const error = out as PayError;
  expect(error.ok).toBe(false);
  expect(error.code).toBe('gatekeeper_rejected');
  return error;
}

describe('the Lab Library, end to end', () => {
  it('sells a page inside the demo mandate: the Gatekeeper accepts, the facilitator verifies and settles once', async () => {
    const { world } = await openWorld();
    const agent = await world.agent();
    expect(DEMO_LIMITS).toEqual({ maxAmountPerPayment: 20_000, maxAmountPerDay: 100_000 });

    const out = paid(await agent.tool.pay(url(PAGE_PATH)));
    await agent.tool.settled();

    expect(out.payment?.amount).toBe(String(PAGE_PRICE));
    expect(out.body).toContain('ALPHA-FIXTURE-BODY');
    expect(world.facilitator.calls).toEqual({ verify: 1, settle: 1 });
    expect(agent.challenges).toHaveLength(0); // Nobody was asked: the mandate covers the page.
    // The chain travels on the paid retry only, and no approval header goes with a page inside the mandate.
    const retries = agent.seen.filter((r) => r.paid);
    expect(retries).toHaveLength(1);
    expect(retries[0]?.headers.has('ttt-chain')).toBe(true);
    expect(retries[0]?.headers.has('ttt-approval')).toBe(false);
    expect(agent.seen.filter((r) => !r.paid).some((r) => r.headers.has('ttt-chain'))).toBe(false);
  });

  it('sells a notebook over the per-payment limit with the Owner\u2019s approval, signed with the Seal', async () => {
    const { world } = await openWorld();
    const agent = await world.agent({ answer: 'approve' });

    const out = paid(await agent.tool.pay(url(NOTEBOOK_PATH)));
    await agent.tool.settled();

    expect(out.payment?.amount).toBe(String(NOTEBOOK_PRICE));
    expect(out.body).toContain('ALPHA-FIXTURE-BODY');
    expect(out.body).toContain('BETA-FIXTURE-BODY');
    expect(agent.challenges).toHaveLength(1);
    expect(agent.challenges[0]?.purpose.startsWith('ttt-pay/2 ')).toBe(true);
    const retry = agent.seen.find((r) => r.paid);
    expect(retry?.headers.has('ttt-approval')).toBe(true);
    expect(world.facilitator.calls).toEqual({ verify: 1, settle: 1 });
  });

  it('never reaches the Library with a payment when the Owner declines the notebook', async () => {
    const { world } = await openWorld();
    const agent = await world.agent({ answer: 'decline' });

    const out = await agent.tool.pay(url(NOTEBOOK_PATH));

    expect(out).toMatchObject({ ok: false });
    expect(agent.seen.filter((r) => r.paid)).toHaveLength(0);
    expect(agent.signerCalls()).toBe(0);
    expect(world.facilitator.calls).toEqual({ verify: 0, settle: 0 });
  });

  it('rejects a notebook sent without the approval before any settlement', async () => {
    const { world } = await openWorld();
    const agent = await world.agent({ answer: 'approve', tamper: withoutHeader('ttt-approval') });

    const error = rejected(await agent.tool.pay(url(NOTEBOOK_PATH)));

    expect(error.rejection).toBe('amount_exceeded');
    expect(world.facilitator.calls).toEqual({ verify: 0, settle: 0 });
    expect(agent.seen.filter((r) => r.paid).map((r) => r.status)).toEqual([402]);
    expect(JSON.stringify(error)).not.toContain('BETA-FIXTURE-BODY');
  });

  it('rejects a payment from another purse before any settlement', async () => {
    const { world } = await openWorld();
    const agent = await world.agent({ tamper: withPayer(OTHER_PAYER) });

    const error = rejected(await agent.tool.pay(url(PAGE_PATH)));

    expect(error.rejection).toBe('wrong_payer');
    expect(world.facilitator.calls).toEqual({ verify: 0, settle: 0 });
  });

  describe('revocation', () => {
    it('stops an agent that follows the Registry once the Wallet published the revoked mandate', async () => {
      const { world } = await openWorld();
      const agent = await world.agent();
      paid(await agent.tool.pay(url(PAGE_PATH)));
      const before = { ...world.facilitator.calls };

      const mandateId = agent.mandateIds[0] as string;
      expect((await world.publish([mandateId], 2)).status).toBe(204);
      const out = await agent.tool.pay(url(OTHER_PAGE_PATH));

      expect(out).toMatchObject({ ok: false });
      expect(agent.seen.filter((r) => r.paid)).toHaveLength(1); // Only the first purchase got that far.
      expect(world.facilitator.calls).toEqual(before);
    });

    it('rejects a revoked mandate at the Gatekeeper when the agent still holds an older list', async () => {
      const { world, firstList } = await openWorld();
      // The agent works offline from a cache that holds list 1; it does not know about the revocation.
      const agent = await world.agent({ online: false, cachedList: firstList });
      paid(await agent.tool.pay(url(PAGE_PATH)));
      const before = { ...world.facilitator.calls };

      expect((await world.publish([agent.mandateIds[0] as string], 2)).status).toBe(204);
      world.clock.advance(20_000); // Past the Library's refresh interval of 15 s.
      const error = rejected(await agent.tool.pay(url(OTHER_PAGE_PATH)));

      expect(error.rejection).toBe('revoked');
      expect(world.facilitator.calls).toEqual(before);
    });

    it('refuses to take an older list: the Registry keeps the newest', async () => {
      const { world } = await openWorld();
      expect((await world.publish(['some-id'], 3)).status).toBe(204);
      expect((await world.publish([], 2)).status).toBe(409);
    });
  });

  it('keeps its books and the revocation lists across a restart of the Library and of the Registry', async () => {
    const { world } = await openWorld();
    const agent = await world.agent();
    paid(await agent.tool.pay(url(PAGE_PATH))); // 10 000
    paid(await agent.tool.pay(url(NOTEBOOK_PATH))); // 30 000, approved

    const listUrl = `${REGISTRY}/v1/revocations?did=${encodeURIComponent(world.keys.owner.did)}`;
    const stored = await (await world.hosts.registry.fetch(new Request(listUrl))).text();
    await world.restartRegistry();
    world.restartLibrary();
    const afterRestart = await world.hosts.registry.fetch(new Request(listUrl));
    expect(afterRestart.status).toBe(200);
    expect(await afterRestart.text()).toBe(stored);

    // The same agent keeps buying until its own books reach the daily limit: 40 000 + 6 x 10 000.
    for (let i = 0; i < 6; i += 1) paid(await agent.tool.pay(url(OTHER_PAGE_PATH)));
    await agent.tool.settled();
    expect(world.facilitator.calls).toEqual({ verify: 8, settle: 8 });

    // A fresh agent store with the same mandate knows nothing of that spending. The Library's persisted ledger does.
    const fresh = await world.agent({ mandateCredentials: agent.mandateCredentials });
    const error = rejected(await fresh.tool.pay(url(PAGE_PATH)));
    expect(error.rejection).toBe('daily_limit_exceeded');
    expect(world.facilitator.calls).toEqual({ verify: 8, settle: 8 });
  });

  it('leaves a seller without a challenge unchanged', async () => {
    const { world } = await openWorld();
    // The agent holds a person presentation and knows the Registry, but a plain shop asks for neither.
    const agent = await world.agent({ mandates: [{ counterparty: PLAIN }] });

    const out = paid(await agent.tool.pay(`${PLAIN}/paid`));
    await agent.tool.settled();

    expect(out.body).toContain('PLAIN-SHOP-CONTENT');
    expect(out.payment?.amount).toBe(String(PAGE_PRICE));
    expect(tttHeaderNames(agent.seen)).toEqual([]);
    expect(agent.seen.some((r) => r.responseHeaders.has('ttt-challenge'))).toBe(false);
    expect(world.facilitator.calls).toEqual({ verify: 1, settle: 1 });
    expect(agent.fs.reads.filter((p) => /(person|revocation-cache)\.json$/.test(p))).toEqual([]);
    expect(agent.registryCalls).toEqual([]);
    // The binding check reads the identity once, as before this spec; no chain is built, so there is no second read.
    expect(agent.fs.reads.filter((p) => p.endsWith('agent-key.json'))).toHaveLength(1);
  });
});
