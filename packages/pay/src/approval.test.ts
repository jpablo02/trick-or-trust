import { loadBinding, recordDenial } from '@trick-or-trust/guard';
import { PAYMENT_ASSET, PAYMENT_NETWORK } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { requestApproval, type ApprovalContext, type ApprovalRequest } from './approval.js';
import { paymentHash } from './purpose.js';
import { NOW, PAY_TO } from './testing/arbitraries.js';
import { createWorld, STORE, type World } from './testing/world.js';

const requirement = { scheme: 'exact', network: PAYMENT_NETWORK, asset: PAYMENT_ASSET, amount: 10_000, payTo: PAY_TO } as const;
const request: ApprovalRequest = { origin: 'https://shop.example', requirement, reason: 'over_payment_limit', mandateId: 'mandate-1' };

async function context(world: World, over: Partial<ApprovalContext> = {}): Promise<ApprovalContext> {
  const binding = await loadBinding({ clock: world.clock, fs: world.fs, agentStore: STORE });
  if (!binding.ok) throw new Error('binding');
  return {
    deps: world.deps,
    config: world.config,
    binding: binding.value,
    storeDir: STORE,
    ledger: { fs: world.fs, clock: world.clock, storeDir: STORE, random: world.deps.random },
    deadlineAt: world.clock.now() + world.config.deadlineSeconds * 1000,
    ...over,
  };
}

describe('requestApproval', () => {
  it('approved: one ledger entry with the mandate id and the instant of the approval', async () => {
    const world = await createWorld({});
    const out = await requestApproval(await context(world), request);
    expect(out).toEqual({ ok: true, challengeId: expect.any(String) });
    expect(await world.ledger()).toEqual([{ at: NOW, amount: 10_000, mandateId: 'mandate-1' }]);
  });

  it('records an approval with no mandate as a null mandate id', async () => {
    const world = await createWorld({});
    await requestApproval(await context(world), { ...request, reason: 'no_mandate', mandateId: undefined });
    expect(await world.ledger()).toEqual([{ at: NOW, amount: 10_000, mandateId: null }]);
  });

  it('an active cooldown for this payment hash refuses before the Owner is asked', async () => {
    const world = await createWorld({});
    await recordDenial(world.fs, STORE, paymentHash(request.origin, requirement), NOW, 600_000);
    expect(await requestApproval(await context(world), request)).toEqual({ ok: false, code: 'retry_cooldown', challengeId: '' });
    expect(world.relayRequests).toEqual([]);
    // Another payment is not cooling down.
    const other = await requestApproval(await context(world), { ...request, requirement: { ...requirement, amount: 10_001 } });
    expect(other.ok).toBe(true);
  });

  it('the hash ignores the letter case of the address and the asset, and depends on every payment field', () => {
    const base = paymentHash('https://shop.example', requirement);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(paymentHash('https://shop.example', { ...requirement, payTo: PAY_TO.toUpperCase().replace('0X', '0x') })).toBe(base);
    expect(paymentHash('https://shop.example', { ...requirement, asset: requirement.asset.toLowerCase() })).toBe(base);
    expect(paymentHash('https://other.example', requirement)).not.toBe(base);
    expect(paymentHash('https://shop.example', { ...requirement, amount: 10_001 })).not.toBe(base);
    expect(paymentHash('https://shop.example', { ...requirement, payTo: '0x3333333333333333333333333333333333333333' })).not.toBe(base);
  });

  it('three denials of other payments pause every ask (burst)', async () => {
    const world = await createWorld({});
    for (const n of [1, 2, 3]) await recordDenial(world.fs, STORE, `${n}`.repeat(64), NOW, 600_000);
    expect(await requestApproval(await context(world), request)).toEqual({ ok: false, code: 'owner_paused', challengeId: '' });
  });

  it('an approval that arrives after the tool gave up is dropped, not recorded', async () => {
    const world = await createWorld({});
    const out = await requestApproval(await context(world, { isClosed: () => true }), request);
    expect(out).toMatchObject({ ok: false, code: 'timeout' });
    expect(await world.ledger()).toEqual([]);
  });

  it('never throws: a broken dependency is internal_error', async () => {
    const world = await createWorld({});
    const ctx = await context(world, { config: null as never });
    expect(await requestApproval(ctx, request)).toMatchObject({ ok: false, code: 'internal_error' });
  });
});
