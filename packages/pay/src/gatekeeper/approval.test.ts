import { loadBinding, recordDenial } from '@trick-or-trust/guard';
import { parseGatekeeperPurpose, PAYMENT_ASSET, PAYMENT_NETWORK } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { paymentHash } from '../purpose.js';
import { NOW, PAY_TO } from '../testing/arbitraries.js';
import { createWorld, STORE, type World } from '../testing/world.js';
import {
  gatekeeperDeadline,
  isApprovableReason,
  requestGatekeeperApproval,
  type GatekeeperApprovalContext,
  type GatekeeperApprovalRequest,
} from './approval.js';

const NONCE = 'AAAAAAAAAAAAAAAAAAAAAA';
const ORIGIN = 'https://library.example';
const requirement = { scheme: 'exact', network: PAYMENT_NETWORK, asset: PAYMENT_ASSET, amount: 30_000, payTo: PAY_TO } as const;
const nowSeconds = Math.floor(NOW / 1000);

const request = (over: Partial<GatekeeperApprovalRequest> = {}, expIn = 180): GatekeeperApprovalRequest => ({
  origin: ORIGIN,
  requirement,
  reason: 'over_payment_limit',
  challenge: { audience: ORIGIN, nonce: NONCE, exp: nowSeconds + expIn },
  ...over,
});

async function context(world: World, over: Partial<GatekeeperApprovalContext> = {}): Promise<GatekeeperApprovalContext> {
  const binding = await loadBinding({ clock: world.clock, fs: world.fs, agentStore: STORE });
  if (!binding.ok) throw new Error('binding');
  return {
    deps: world.deps,
    config: world.config,
    binding: binding.value,
    storeDir: STORE,
    deadlineAt: world.clock.now() + world.config.deadlineSeconds * 1000,
    ...over,
  };
}

describe('requestGatekeeperApproval', () => {
  it('approved: returns the evidence, asks with a ttt-pay/2 purpose built from facts, records nothing', async () => {
    const world = await createWorld({});
    const out = await requestGatekeeperApproval(await context(world), request());
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.evidence.jws.split('.')).toHaveLength(3);
    expect(out.evidence.challenge.purpose).toBe(
      `ttt-pay/2 s=${ORIGIN} p=${PAY_TO} a=30000 t=${PAYMENT_ASSET} n=${PAYMENT_NETWORK} r=over_payment_limit k=${NONCE}`,
    );
    expect(parseGatekeeperPurpose(out.evidence.challenge.purpose)).toMatchObject({ origin: ORIGIN, amount: 30_000, nonce: NONCE });
    expect(await world.ledger()).toEqual([]);
    expect(await world.denials()).toEqual([]);
    // The evidence is not written anywhere.
    expect(world.fs.text(STORE + '/ledger.json') ?? '').not.toContain(out.evidence.jws);
    expect(JSON.stringify(world.logLines())).not.toContain(out.evidence.jws);
  });

  it('asks for over_daily_limit too', async () => {
    const world = await createWorld({});
    const out = await requestGatekeeperApproval(await context(world), request({ reason: 'over_daily_limit' }));
    expect(out.ok).toBe(true);
    expect(world.challenges[0]?.purpose).toContain(' r=over_daily_limit ');
  });

  it('any other ask is gatekeeper_requires_mandate and the Owner is not asked', async () => {
    const world = await createWorld({});
    expect(isApprovableReason('no_mandate')).toBe(false);
    for (const reason of ['no_mandate', 'payer_mismatch', '', undefined, 7]) {
      const out = await requestGatekeeperApproval(await context(world), request({ reason: reason as never }));
      expect(out).toEqual({ ok: false, code: 'gatekeeper_requires_mandate', challengeId: '' });
    }
    expect(world.relayRequests).toEqual([]);
    expect(await world.denials()).toEqual([]);
  });

  it('under 20 s left before challenge expiry minus 10 s is challenge_too_short, nothing asked, no cooldown', async () => {
    const world = await createWorld({});
    const out = await requestGatekeeperApproval(await context(world), request({}, 29));
    expect(out).toEqual({ ok: false, code: 'challenge_too_short', challengeId: '' });
    expect(world.relayRequests).toEqual([]);
    expect(await world.denials()).toEqual([]);
  });

  it('exactly 20 s left is asked, and the Challenge expires no later than expiry minus 10 s', async () => {
    const world = await createWorld({});
    const out = await requestGatekeeperApproval(await context(world), request({}, 30));
    expect(out.ok).toBe(true);
    expect(world.challenges[0]?.expiresAt).toBeLessThanOrEqual(NOW + 20_000);
  });

  it('the existing deadline wins when it is earlier', async () => {
    const world = await createWorld({});
    const out = await requestGatekeeperApproval(await context(world, { deadlineAt: NOW + 15_000 }), request());
    expect(out).toEqual({ ok: false, code: 'challenge_too_short', challengeId: '' });
  });

  it('an active cooldown refuses before the Owner is asked', async () => {
    const world = await createWorld({});
    await recordDenial(world.fs, STORE, paymentHash(ORIGIN, requirement), NOW, 600_000);
    expect(await requestGatekeeperApproval(await context(world), request())).toEqual({
      ok: false,
      code: 'retry_cooldown',
      challengeId: '',
    });
    expect(world.relayRequests).toEqual([]);
  });

  it('a decline is denied with no evidence', async () => {
    const world = await createWorld({ answer: 'decline' });
    const out = await requestGatekeeperApproval(await context(world), request());
    expect(out.ok).toBe(false);
    expect(out).not.toHaveProperty('evidence');
  });

  it('a purpose that does not fit is purpose_too_long and nothing is asked', async () => {
    const world = await createWorld({});
    const origin = `https://${'a'.repeat(100)}.example`;
    const out = await requestGatekeeperApproval(await context(world), request({ origin }));
    expect(out).toEqual({ ok: false, code: 'purpose_too_long', challengeId: '' });
    expect(world.relayRequests).toEqual([]);
  });

  it('owner settings missing: config code, nothing asked', async () => {
    const world = await createWorld({ ownerSettings: false });
    const out = await requestGatekeeperApproval(await context(world), request());
    expect(out).toMatchObject({ ok: false, code: 'config_missing' });
    expect(world.relayRequests).toEqual([]);
  });

  it('an approval that arrives after the tool gave up is dropped', async () => {
    const world = await createWorld({});
    const out = await requestGatekeeperApproval(await context(world, { isClosed: () => true }), request());
    expect(out).toMatchObject({ ok: false, code: 'timeout' });
  });

  it('never throws: a broken dependency is internal_error', async () => {
    const world = await createWorld({});
    const out = await requestGatekeeperApproval(await context(world, { config: null as never }), request());
    expect(out).toMatchObject({ ok: false, code: 'internal_error' });
  });
});

describe('gatekeeperDeadline', () => {
  it('is min(deadline, expiry - 10 s)', () => {
    expect(gatekeeperDeadline(5_000_000, 4_000)).toBe(3_990_000);
    expect(gatekeeperDeadline(3_000_000, 4_000)).toBe(3_000_000);
  });

  it('property: never later than either limit, and equal to one of them', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 4e12 }), fc.integer({ min: 0, max: 4e9 }), (deadlineAt, exp) => {
        const d = gatekeeperDeadline(deadlineAt, exp);
        expect(d).toBeLessThanOrEqual(deadlineAt);
        expect(d).toBeLessThanOrEqual(exp * 1000 - 10_000);
        expect([deadlineAt, exp * 1000 - 10_000]).toContain(d);
      }),
    );
  });

  it('property: the Owner is asked iff 20 s or more remain before the capped deadline', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: -20, max: 400 }), fc.integer({ min: 1, max: 290 }), async (expIn, budget) => {
        const world = await createWorld({});
        const ctx = await context(world, { deadlineAt: NOW + budget * 1000 });
        const out = await requestGatekeeperApproval(ctx, request({}, expIn));
        const remaining = Math.min(budget * 1000, expIn * 1000 - 10_000);
        const asked = world.relayRequests.length > 0;
        expect(asked).toBe(remaining >= 20_000);
        if (!asked) expect(out).toEqual({ ok: false, code: 'challenge_too_short', challengeId: '' });
      }),
      { numRuns: 30 },
    );
  });
});
