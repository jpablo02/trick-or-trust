import { jwkToDid } from '@trick-or-trust/seal';
import { describe, expect, it, vi } from 'vitest';
import { DAY_MS, PAY_NOW, PAY_PAYER, PAY_RELAY, newAgentDid, paymentRig, validPaymentForm } from '../testing/payment-mandate.js';
import { retryConnectMandate } from './connect.js';
import type { ConnectOffer, RetryConnectDeps } from './connect.js';

const BINDING_ID = 'A'.repeat(43);
const MANDATE_ID = 'B'.repeat(43);

async function setup() {
  const rig = await paymentRig();
  await rig.store.replacePerson('https://registry.example', {
    id: 'p1',
    issuer: 'https://registry.example',
    name: 'Ada',
    expiresAt: PAY_NOW + 365 * DAY_MS,
    token: 'not-a-real-token',
  });
  const offer: ConnectOffer = {
    agentDid: await newAgentDid(),
    relayOrigin: PAY_RELAY,
    bindingOfferId: BINDING_ID,
    mandateOfferId: MANDATE_ID,
    payerAddress: PAY_PAYER,
    proposedLimits: validPaymentForm(),
  };
  return { rig, offer };
}

function relay(status: number) {
  const posted: string[] = [];
  const fetchFn = vi.fn(async (url: string) => {
    posted.push(url.split('/')[5] ?? '');
    return new Response(null, { status });
  });
  return { fetchFn: fetchFn as unknown as typeof fetch, posted };
}

const depsOf = (
  rig: Awaited<ReturnType<typeof paymentRig>>,
  fetchFn: typeof fetch,
  extra: Partial<RetryConnectDeps> = {},
): RetryConnectDeps => ({
  gate: rig.gate,
  ledger: rig.ledger,
  store: rig.store,
  clock: rig.clock,
  fetch: fetchFn,
  validityDays: 30,
  hosts: () => new Set([PAY_RELAY]),
  ...extra,
});

const publishDepsOf = (rig: Awaited<ReturnType<typeof paymentRig>>) => ({
  config: { registryOrigin: 'https://registry.example' },
  fetch: (async () => new Response(null, { status: 500 })) as unknown as typeof fetch,
  hosts: () => new Set(['https://registry.example']),
  gate: rig.gate,
  ledger: rig.ledger,
  store: rig.store,
  clock: rig.clock,
});

describe('retryConnectMandate', () => {
  it('requests only the mandate step, posts only the mandate offer and never stores a binding', async () => {
    const { rig, offer } = await setup();
    const { fetchFn, posted } = relay(202);
    const r = await retryConnectMandate(offer, validPaymentForm(), depsOf(rig, fetchFn));
    expect(r.ok).toBe(true);
    expect(rig.request).toHaveBeenCalledTimes(1);
    expect(rig.request).toHaveBeenCalledWith(['mandate']);
    expect(posted).toEqual([MANDATE_ID]);
    expect(await rig.store.listBindings()).toEqual([]);
    expect(await rig.store.listMandates()).toHaveLength(1);
    expect(rig.ledger.take(rig.grants[0] as never, 'mandate', PAY_NOW)).toMatchObject({ ok: false });
  });

  it('requests the list step too when the first list is due, and a publish failure keeps the mandate', async () => {
    const { rig, offer } = await setup();
    const { fetchFn, posted } = relay(202);
    const r = await retryConnectMandate(offer, validPaymentForm(), depsOf(rig, fetchFn, { publish: publishDepsOf(rig) }));
    expect(rig.request).toHaveBeenCalledTimes(1);
    expect(rig.request).toHaveBeenCalledWith(['mandate', 'revocation-list']);
    expect(posted).toEqual([MANDATE_ID]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.publish).toMatchObject({ ok: false, status: 'not_published' });
    expect(await rig.store.listMandates()).toHaveLength(1);
    expect(rig.ledger.take(rig.grants[0] as never, 'revocation-list', PAY_NOW)).toMatchObject({ ok: false });
  });

  it('re-checks the host and asks for no passkey check when it is not allowed', async () => {
    const { rig, offer } = await setup();
    const { fetchFn, posted } = relay(202);
    const r = await retryConnectMandate(offer, validPaymentForm(), depsOf(rig, fetchFn, { hosts: () => new Set() }));
    expect(r).toEqual({ ok: false, error: { code: 'host_not_allowed' } });
    expect(rig.request).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
  });

  it('re-checks that the agent key is not the Owner key', async () => {
    const { rig, offer } = await setup();
    const owner = await rig.store.getOwner();
    const did = jwkToDid(owner!.publicJwk);
    if (!did.ok) throw new Error('owner did');
    const { fetchFn, posted } = relay(202);
    const r = await retryConnectMandate({ ...offer, agentDid: did.value }, validPaymentForm(), depsOf(rig, fetchFn));
    expect(r).toEqual({ ok: false, error: { code: 'own_key' } });
    expect(rig.request).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
  });

  it.each([404, 409])('tells the Owner to run `ttt-pay mandate receive` on %i (expired or used)', async (status) => {
    const { rig, offer } = await setup();
    const { fetchFn } = relay(status);
    const r = await retryConnectMandate(offer, validPaymentForm(), depsOf(rig, fetchFn));
    expect(r).toEqual({
      ok: false,
      error: { code: 'mandate_offer_gone', instruction: 'ttt-pay mandate receive', status },
    });
    expect(await rig.store.listMandates()).toEqual([]);
    expect(rig.ledger.take(rig.grants[0] as never, 'mandate', PAY_NOW)).toMatchObject({ ok: false });
  });

  it.each([400, 403, 500])('keeps a %i answer as mandate_rejected, not the receive instruction', async (status) => {
    const { rig, offer } = await setup();
    const { fetchFn } = relay(status);
    const r = await retryConnectMandate(offer, validPaymentForm(), depsOf(rig, fetchFn));
    expect(r).toEqual({ ok: false, error: { code: 'mandate_rejected', status } });
    expect(await rig.store.listMandates()).toEqual([]);
    expect(rig.ledger.take(rig.grants[0] as never, 'mandate', PAY_NOW)).toMatchObject({ ok: false });
  });

  it('takes the mandate dates from the clock reading after the passkey check', async () => {
    const { rig, offer } = await setup();
    let t = PAY_NOW;
    const gate = {
      mode: rig.gate.mode,
      request: async (steps: Parameters<typeof rig.gate.request>[0]) => {
        t += 20_000;
        return { ok: true, grant: rig.ledger.mint(steps, t) } as const;
      },
    };
    const { fetchFn } = relay(202);
    const r = await retryConnectMandate(offer, validPaymentForm(), { ...depsOf(rig, fetchFn), gate, clock: () => t });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.limits.notBefore).toBe(PAY_NOW + 20_000);
    expect(r.value.limits.notAfter).toBe(PAY_NOW + 20_000 + 30 * DAY_MS);
  });
});
