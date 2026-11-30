import { describe, expect, it, vi } from 'vitest';
import { DAY_MS, PAY_NOW, PAY_PAYER, PAY_RELAY, newAgentDid, paymentRig, validPaymentForm } from '../testing/payment-mandate.js';
import { deliverConnect } from './connect.js';
import type { ConnectOffer, DeliverConnectDeps } from './connect.js';

const BINDING_ID = 'A'.repeat(43);
const MANDATE_ID = 'B'.repeat(43);

async function setup(opts: { unlock?: boolean } = {}) {
  const rig = await paymentRig(opts);
  await rig.store.replacePerson('https://registry.example', {
    id: 'p1',
    issuer: 'https://registry.example',
    name: 'Ada',
    expiresAt: PAY_NOW + 365 * DAY_MS,
    token: 'not-a-real-token',
  });
  const agentDid = await newAgentDid();
  const offer: ConnectOffer = {
    agentDid,
    relayOrigin: PAY_RELAY,
    bindingOfferId: BINDING_ID,
    mandateOfferId: MANDATE_ID,
    payerAddress: PAY_PAYER,
    proposedLimits: validPaymentForm(),
  };
  return { rig, offer };
}

/** A fetch double that answers per offer id and records the order of the posts. */
function relay(statusFor: (offerId: string) => number | 'throw') {
  const posted: string[] = [];
  const fetchFn = vi.fn(async (url: string) => {
    const id = url.split('/')[5] ?? '';
    posted.push(id);
    const s = statusFor(id);
    if (s === 'throw') throw new TypeError('network down');
    return new Response(null, { status: s });
  });
  return { fetchFn: fetchFn as unknown as typeof fetch, posted };
}

const depsOf = (rig: Awaited<ReturnType<typeof paymentRig>>, fetchFn: typeof fetch, extra: Partial<DeliverConnectDeps> = {}): DeliverConnectDeps => ({
  gate: rig.gate,
  ledger: rig.ledger,
  store: rig.store,
  clock: rig.clock,
  fetch: fetchFn,
  validityDays: 30,
  ...extra,
});

describe('deliverConnect', () => {
  it('requests one grant, signs and posts binding then mandate, and retires the grant', async () => {
    const { rig, offer } = await setup();
    const { fetchFn, posted } = relay(() => 202);
    const r = await deliverConnect(offer, validPaymentForm(), depsOf(rig, fetchFn));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(rig.request).toHaveBeenCalledTimes(1);
    expect(rig.request).toHaveBeenCalledWith(['binding', 'mandate']);
    expect(posted).toEqual([BINDING_ID, MANDATE_ID]);
    expect(await rig.store.listBindings()).toEqual([r.binding]);
    expect(await rig.store.listMandates()).toEqual([r.mandate]);
    expect(r.mandate.expiresAt).toBeLessThanOrEqual(r.binding.expiresAt);
    expect(r.binding.expiresAt).toBe(PAY_NOW + 30 * DAY_MS);
    for (const step of ['binding', 'mandate'] as const) {
      expect(rig.ledger.take(rig.grants[0] as never, step, PAY_NOW)).toMatchObject({ ok: false });
    }
  });

  it('leaves no stored binding and posts nothing more when the binding post fails', async () => {
    const { rig, offer } = await setup();
    const { fetchFn, posted } = relay(() => 500);
    const r = await deliverConnect(offer, validPaymentForm(), depsOf(rig, fetchFn));
    expect(r).toEqual({ ok: false, error: { code: 'binding_rejected', status: 500 }, bindingDelivered: false });
    expect(posted).toEqual([BINDING_ID]);
    expect(await rig.store.listBindings()).toEqual([]);
    expect(await rig.store.listMandates()).toEqual([]);
    expect(rig.ledger.take(rig.grants[0] as never, 'mandate', PAY_NOW)).toMatchObject({ ok: false });
  });

  it('keeps the stored binding when the binding post is unreachable', async () => {
    const { rig, offer } = await setup();
    const { fetchFn, posted } = relay(() => 'throw');
    const r = await deliverConnect(offer, validPaymentForm(), depsOf(rig, fetchFn));
    expect(r).toEqual({ ok: false, error: { code: 'binding_unreachable' }, bindingDelivered: false });
    expect(posted).toEqual([BINDING_ID]);
    expect(await rig.store.listBindings()).toHaveLength(1);
    expect(await rig.store.listMandates()).toEqual([]);
  });

  it('reports bindingDelivered when the mandate post fails, and keeps the binding', async () => {
    const { rig, offer } = await setup();
    const { fetchFn } = relay((id) => (id === MANDATE_ID ? 'throw' : 202));
    const r = await deliverConnect(offer, validPaymentForm(), depsOf(rig, fetchFn));
    expect(r).toEqual({ ok: false, error: { code: 'mandate_unreachable' }, bindingDelivered: true });
    expect(await rig.store.listBindings()).toHaveLength(1);
    expect(await rig.store.listMandates()).toEqual([]);
    expect(rig.ledger.take(rig.grants[0] as never, 'mandate', PAY_NOW)).toMatchObject({ ok: false });
  });

  it('asks for the list step when due, and a publish failure keeps both credentials', async () => {
    const { rig, offer } = await setup();
    const { fetchFn } = relay(() => 202);
    const publish = {
      config: { registryOrigin: 'https://registry.example' },
      fetch: (async () => new Response(null, { status: 500 })) as unknown as typeof fetch,
      hosts: () => new Set(['https://registry.example']),
      gate: rig.gate,
      ledger: rig.ledger,
      store: rig.store,
      clock: rig.clock,
    };
    const r = await deliverConnect(offer, validPaymentForm(), depsOf(rig, fetchFn, { publish }));
    expect(rig.request).toHaveBeenCalledTimes(1);
    expect(rig.request).toHaveBeenCalledWith(['binding', 'mandate', 'revocation-list']);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.publish).toMatchObject({ ok: false, status: 'not_published' });
    expect(await rig.store.listBindings()).toHaveLength(1);
    expect(await rig.store.listMandates()).toHaveLength(1);
    expect(rig.ledger.take(rig.grants[0] as never, 'revocation-list', PAY_NOW)).toMatchObject({ ok: false });
  });

  it('signs nothing when the validity is not 7, 30 or 90 days, naming validity', async () => {
    const { rig, offer } = await setup();
    const { fetchFn, posted } = relay(() => 202);
    const r = await deliverConnect(offer, validPaymentForm(), depsOf(rig, fetchFn, { validityDays: 45 }));
    expect(r).toEqual({ ok: false, error: { code: 'invalid_form', fields: ['validity'] }, bindingDelivered: false });
    expect(rig.request).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
  });

  it('takes the dates from the clock reading after the passkey check', async () => {
    const { rig, offer } = await setup();
    let t = PAY_NOW;
    // The prompt takes 20 seconds: the grant is minted at the end of it.
    const gate = {
      mode: rig.gate.mode,
      request: async (steps: Parameters<typeof rig.gate.request>[0]) => {
        t += 20_000;
        const grant = rig.ledger.mint(steps, t);
        return { ok: true, grant } as const;
      },
    };
    const { fetchFn } = relay(() => 202);
    const r = await deliverConnect(offer, validPaymentForm(), { ...depsOf(rig, fetchFn), gate, clock: () => t });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const postPrompt = PAY_NOW + 20_000;
    expect(r.binding.expiresAt).toBe(postPrompt + 30 * DAY_MS);
    expect(r.mandate.limits.notBefore).toBe(postPrompt);
    expect(r.mandate.limits.notAfter).toBe(postPrompt + 30 * DAY_MS);
    expect(r.mandate.expiresAt).toBe(r.binding.expiresAt);
  });

  it('ignores typed dates: binding and mandate both end at now + days', async () => {
    const { rig, offer } = await setup();
    const { fetchFn } = relay(() => 202);
    const r = await deliverConnect(
      offer,
      validPaymentForm({ notBefore: PAY_NOW - DAY_MS, notAfter: PAY_NOW + 365 * DAY_MS }),
      depsOf(rig, fetchFn),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.binding.expiresAt).toBe(PAY_NOW + 30 * DAY_MS);
    expect(r.mandate.expiresAt).toBe(PAY_NOW + 30 * DAY_MS);
    expect(r.mandate.limits.notBefore).toBe(PAY_NOW);
  });
});
