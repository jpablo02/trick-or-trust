import { encodeMandatePayload } from '@trick-or-trust/guard/wire';
import { describe, expect, it, vi } from 'vitest';
import { HostNotAllowedError } from '../hosts.js';
import {
  DAY_MS,
  PAY_NOW,
  PAY_OFFER_ID,
  PAY_PAYER,
  PAY_RELAY,
  allPaymentConfirmed,
  decodedParts,
  newAgentDid,
  paymentRig,
  validPaymentForm,
} from '../testing/payment-mandate.js';
import { deliverMandate, prepareMandateOffer } from './mandate-offer.js';
import type { MandateOffer } from './mandate-offer.js';
const hosts = new Set([PAY_RELAY]);
const bindingFor = (agentDid: string, expiresAt = PAY_NOW + DAY_MS) => ({ agentDid: agentDid as never, expiresAt });
describe('prepareMandateOffer', () => {
  it('accepts a good text from an allowed host for a bound agent', async () => {
    const agent = await newAgentDid();
    const text = encodeMandatePayload({ did: agent, relay: PAY_RELAY, id: PAY_OFFER_ID, payer: PAY_PAYER });
    expect(prepareMandateOffer(`  ${text}\n`, hosts, [bindingFor(agent)], PAY_NOW)).toEqual({
      ok: true,
      value: { agentDid: agent, relayOrigin: PAY_RELAY, offerId: PAY_OFFER_ID, payerAddress: PAY_PAYER },
    });
  });
  it('rejects broken text as invalid_qr', async () => {
    const agent = await newAgentDid();
    const good = encodeMandatePayload({ did: agent, relay: PAY_RELAY, id: PAY_OFFER_ID, payer: PAY_PAYER });
    for (const bad of ['', 'hello', good.replace(/&payer=[^&]*/, ''), 'x'.repeat(5000), good + '&extra=1']) {
      expect(prepareMandateOffer(bad, hosts, [bindingFor(agent)])).toEqual({ ok: false, error: 'invalid_qr' });
    }
  });
  it('rejects a Relay outside the allowed hosts', async () => {
    const agent = await newAgentDid();
    const text = encodeMandatePayload({ did: agent, relay: 'https://evil.example', id: PAY_OFFER_ID, payer: PAY_PAYER });
    expect(prepareMandateOffer(text, hosts, [bindingFor(agent)])).toEqual({ ok: false, error: 'host_not_allowed' });
  });
  it('rejects an agent this Wallet has not bound, or whose binding has expired', async () => {
    const agent = await newAgentDid();
    const other = await newAgentDid();
    const text = encodeMandatePayload({ did: agent, relay: PAY_RELAY, id: PAY_OFFER_ID, payer: PAY_PAYER });
    expect(prepareMandateOffer(text, hosts, [], PAY_NOW)).toEqual({ ok: false, error: 'agent_not_bound' });
    expect(prepareMandateOffer(text, hosts, [bindingFor(other)], PAY_NOW)).toEqual({ ok: false, error: 'agent_not_bound' });
    expect(prepareMandateOffer(text, hosts, [bindingFor(agent, PAY_NOW)], PAY_NOW)).toEqual({
      ok: false,
      error: 'agent_not_bound',
    });
  });
  it('never throws for odd input', () => {
    expect(prepareMandateOffer(undefined as never, hosts, [])).toEqual({ ok: false, error: 'invalid_qr' });
  });
});
async function offerFor(): Promise<MandateOffer> {
  return { agentDid: await newAgentDid(), relayOrigin: PAY_RELAY, offerId: PAY_OFFER_ID, payerAddress: PAY_PAYER };
}
describe('deliverMandate', () => {
  it('signs once, stores the mandate and posts {credential} to the Relay; 202 keeps it', async () => {
    const rig = await paymentRig();
    const offer = await offerFor();
    const fetchFn = vi.fn(async () => new Response(null, { status: 202 }));
    const r = await deliverMandate(offer, validPaymentForm(), allPaymentConfirmed(), {
      ...rig,
      fetch: fetchFn as unknown as typeof fetch,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(rig.request).toHaveBeenCalledTimes(1);
    expect(rig.request).toHaveBeenCalledWith(['mandate']);
    expect(await rig.store.listMandates()).toEqual([r.value]);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${PAY_RELAY}/v1/bindings/${PAY_OFFER_ID}/credential`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ credential: r.value.credential });
    expect(r.value.limits).toEqual(validPaymentForm());
    expect(r.value.agentDid).toBe(offer.agentDid);
    // the grant is released
    expect(rig.ledger.take(rig.grants[0] as never, 'mandate', PAY_NOW)).toMatchObject({ ok: false });
  });
  it('never signs a duration into a payment mandate', async () => {
    const rig = await paymentRig();
    const form = { ...validPaymentForm(), maxDurationMinutes: 60 } as never;
    const r = await deliverMandate(await offerFor(), form, allPaymentConfirmed(), {
      ...rig,
      fetch: (async () => new Response(null, { status: 202 })) as unknown as typeof fetch,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Object.keys(r.value.limits)).not.toContain('maxDurationMinutes');
    for (const part of decodedParts(r.value.credential)) expect(part).not.toContain('maxDurationMinutes');
  });
  it('rejects an invalid form before any unlock', async () => {
    const rig = await paymentRig();
    const r = await deliverMandate(
      await offerFor(),
      validPaymentForm({ maxAmountPerDay: 1 }),
      allPaymentConfirmed(),
      { ...rig, fetch: vi.fn() as never },
    );
    expect(r).toEqual({ ok: false, error: { code: 'invalid_form', fields: ['maxAmountPerDay'] } });
    expect(rig.request).not.toHaveBeenCalled();
  });
  it('rejects a missing confirmation before any unlock', async () => {
    const rig = await paymentRig();
    const r = await deliverMandate(
      await offerFor(),
      validPaymentForm(),
      { ...allPaymentConfirmed(), payerAddress: false },
      { ...rig, fetch: vi.fn() as never },
    );
    expect(r).toEqual({ ok: false, error: { code: 'not_confirmed' } });
    expect(rig.request).not.toHaveBeenCalled();
  });
  it('reports a refused unlock and stores nothing', async () => {
    const rig = await paymentRig({ unlock: false });
    const fetchFn = vi.fn();
    const r = await deliverMandate(await offerFor(), validPaymentForm(), allPaymentConfirmed(), {
      ...rig,
      fetch: fetchFn as never,
    });
    expect(r).toMatchObject({ ok: false, error: { code: 'unlock_denied' } });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(await rig.store.listMandates()).toEqual([]);
  });
  it('removes the mandate when the Relay answers anything but 202', async () => {
    for (const status of [200, 201, 204, 400, 404, 409, 500]) {
      const rig = await paymentRig();
      const r = await deliverMandate(await offerFor(), validPaymentForm(), allPaymentConfirmed(), {
        ...rig,
        fetch: (async () => new Response(null, { status })) as unknown as typeof fetch,
      });
      expect(r).toEqual({ ok: false, error: { code: 'relay_rejected', status } });
      expect(await rig.store.listMandates()).toEqual([]);
    }
  });
  it('removes the mandate on a network failure or a blocked host', async () => {
    const rig = await paymentRig();
    const down = await deliverMandate(await offerFor(), validPaymentForm(), allPaymentConfirmed(), {
      ...rig,
      fetch: (async () => {
        throw new Error('down');
      }) as unknown as typeof fetch,
    });
    expect(down).toEqual({ ok: false, error: { code: 'relay_unreachable' } });
    expect(await rig.store.listMandates()).toEqual([]);
    const blocked = await deliverMandate(await offerFor(), validPaymentForm(), allPaymentConfirmed(), {
      ...rig,
      fetch: (async () => {
        throw new HostNotAllowedError(PAY_RELAY);
      }) as unknown as typeof fetch,
    });
    expect(blocked).toEqual({ ok: false, error: { code: 'host_not_allowed' } });
    expect(await rig.store.listMandates()).toEqual([]);
  });
  it('refuses a form that is not a payment mandate', async () => {
    const rig = await paymentRig();
    const r = await deliverMandate(
      await offerFor(),
      { action: 'book', counterparty: 'clinic', maxDurationMinutes: 10, notBefore: PAY_NOW, notAfter: PAY_NOW + DAY_MS },
      allPaymentConfirmed(),
      { ...rig, fetch: vi.fn() as never },
    );
    expect(r).toEqual({ ok: false, error: { code: 'invalid_form', fields: ['action'] } });
    expect(rig.request).not.toHaveBeenCalled();
  });
});
