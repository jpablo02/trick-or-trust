import fc from 'fast-check';
import { askOwner, COOLDOWN_CODES, loadBinding, type DenyCode } from '@trick-or-trust/guard';
import { describe, expect, it } from 'vitest';
import { requestApproval, type ApprovalContext } from './approval.js';
import { payCodeFromDeny } from './errors.js';
import { createWorld, STORE, type RelayAnswer, type World } from './testing/world.js';
import { PAY_TO } from './testing/arbitraries.js';
import { PAYMENT_ASSET, PAYMENT_NETWORK } from '@trick-or-trust/seal';

const RUNS = { numRuns: 100 };

describe('Feature: agent-payments, Property 17: approval is single-use and limit-neutral', () => {
  it('each approved payment gets its own challenge, one signing and exactly one ledger entry; mandates and denials do not change', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 100_000 }), fc.constantFrom('no_mandate', 'over_payment_limit'), async (amount, kind) => {
        const world = await createWorld({
          answer: 'approve',
          mandates: kind === 'no_mandate' ? [] : [{ maxAmountPerPayment: 1, maxAmountPerDay: 1_000_000 }],
          seller: { body: 'x' },
        });
        const mandatesBefore = world.mandatesFileText();
        const url = `https://shop.example/paid?amount=${amount}`;
        // `maxAmountPerPayment: 1` makes every amount above 1 an over-limit ask; amount 1 would be allowed without asking.
        const asked = kind === 'no_mandate' || amount > 1;
        const first = await world.tool.pay(url);
        expect(first.ok).toBe(true);
        if (asked) {
          expect(world.challenges).toHaveLength(1);
          expect(world.signer.calls).toBe(1);
          expect(await world.ledger()).toHaveLength(1);
          const second = await world.tool.pay(url);
          expect(second.ok).toBe(true);
          // The first approval was consumed: the second identical payment needs a new challenge.
          expect(world.challenges).toHaveLength(2);
          expect(world.challenges[1]?.nonce).not.toBe(world.challenges[0]?.nonce);
          expect(world.signer.calls).toBe(2);
          expect(await world.ledger()).toHaveLength(2);
        }
        expect(world.mandatesFileText()).toBe(mandatesBefore);
        expect(await world.denials()).toEqual([]);
        for (const entry of await world.ledger()) expect(entry.amount).toBe(amount);
      }),
      RUNS,
    );
  });
});

const ANSWERS: readonly RelayAnswer[] = ['approve', 'decline', 'tampered', 'attacker', 'garbage', 'expired', 'none', 'unavailable'];

async function approvalContext(world: World): Promise<ApprovalContext> {
  const binding = await loadBinding({ clock: world.clock, fs: world.fs, agentStore: STORE });
  if (!binding.ok) throw new Error('binding');
  return {
    deps: world.deps,
    config: world.config,
    binding: binding.value,
    storeDir: STORE,
    ledger: { fs: world.fs, clock: world.clock, storeDir: STORE, random: world.deps.random },
    deadlineAt: world.clock.now() + world.config.deadlineSeconds * 1000,
  };
}

const request = {
  origin: 'https://shop.example',
  requirement: { scheme: 'exact', network: PAYMENT_NETWORK, asset: PAYMENT_ASSET, amount: 10_000, payTo: PAY_TO },
  reason: 'no_mandate',
  mandateId: undefined,
} as const;

describe('Feature: agent-payments, Property 19: owner flow reuse', () => {
  it('for any answer the pay flow gives the Guard flow\'s verdict for the same challenge, and starts the same cooldown', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...ANSWERS), async (answer) => {
        const env = { TTT_PAY_APPROVAL_SECONDS: '60' };
        const guardWorld = await createWorld({ answer, env });
        const direct = await approvalContext(guardWorld);
        const owner = guardWorld.config.owner;
        if (owner === undefined) throw new Error('owner settings');
        const guardVerdict = await askOwner(guardWorld.deps, owner, direct.binding, { purpose: 'ttt-pay/1 same', deadlineAt: direct.deadlineAt });
        const payWorld = await createWorld({ answer, env });
        const pay = await requestApproval(await approvalContext(payWorld), request);
        const expectedCode: DenyCode | undefined = guardVerdict.outcome.exit === 2 ? guardVerdict.outcome.code : undefined;
        if (expectedCode === undefined) {
          expect(pay.ok).toBe(true);
          expect(await payWorld.ledger()).toHaveLength(1);
        } else {
          expect(pay).toMatchObject({ ok: false, code: payCodeFromDeny(expectedCode) });
          expect(await payWorld.ledger()).toEqual([]);
        }
        // Denials that follow an Owner request start the cooldown; the others do not (same list as the Guard).
        const recorded = (await payWorld.denials()).length;
        expect(recorded).toBe(expectedCode !== undefined && COOLDOWN_CODES.includes(expectedCode) ? 1 : 0);
        expect((await guardWorld.denials()).length).toBe(0);
      }),
      RUNS,
    );
  });
});
