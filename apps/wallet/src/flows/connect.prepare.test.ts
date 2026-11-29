import { encodeConnectPayload } from '@trick-or-trust/guard/wire';
import type { ConnectPayload } from '@trick-or-trust/guard/wire';
import { jwkToDid } from '@trick-or-trust/seal';
import type { Did, PublicJwk } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { prepareConnectOffer, validateConnectForm } from './connect.js';

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;
const RELAY = 'https://relay.example';
const HOSTS: ReadonlySet<string> = new Set([RELAY]);

async function newDid(): Promise<Did> {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as PublicJwk);
  if (!r.ok) throw new Error('did');
  return r.value;
}

const payloadFor = (did: string, over: Partial<ConnectPayload> = {}): string =>
  encodeConnectPayload({
    did,
    relay: RELAY,
    bindingId: 'A'.repeat(43),
    mandateId: 'B'.repeat(43),
    payer: `0x${'a'.repeat(40)}`,
    counterparty: 'https://shop.example',
    maxPerPayment: '20000',
    maxPerDay: '100000',
    days: '90',
    ...over,
  });

describe('prepareConnectOffer', () => {
  it('accepts a good payload and builds the proposed limits', async () => {
    const [agent, owner] = [await newDid(), await newDid()];
    const r = prepareConnectOffer(payloadFor(agent), HOSTS, owner, true, NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.agentDid).toBe(agent);
    expect(r.value.proposedLimits.maxAmountPerDay).toBe(100000);
    expect(r.value.proposedLimits.notAfter).toBe(NOW + 90 * DAY);
  });

  it('rejects unreadable text, unknown host, no owner, own key, no person', async () => {
    const [agent, owner] = [await newDid(), await newDid()];
    expect(prepareConnectOffer('nope', HOSTS, owner, true, NOW)).toEqual({ ok: false, error: 'invalid_qr' });
    expect(prepareConnectOffer(payloadFor(agent), new Set(), owner, true, NOW)).toEqual({ ok: false, error: 'host_not_allowed' });
    expect(prepareConnectOffer(payloadFor(agent), HOSTS, undefined, true, NOW)).toEqual({ ok: false, error: 'no_owner' });
    expect(prepareConnectOffer(payloadFor(owner), HOSTS, owner, true, NOW)).toEqual({ ok: false, error: 'own_key' });
    expect(prepareConnectOffer(payloadFor(agent), HOSTS, owner, false, NOW)).toEqual({ ok: false, error: 'no_person' });
  });

  it('rejects invalid limits: per-payment above per-day and zero amount', async () => {
    const [agent, owner] = [await newDid(), await newDid()];
    expect(prepareConnectOffer(payloadFor(agent, { maxPerPayment: '200000' }), HOSTS, owner, true, NOW)).toEqual({
      ok: false,
      error: 'invalid_limits',
      fields: ['maxAmountPerDay'],
    });
    expect(prepareConnectOffer(payloadFor(agent, { maxPerPayment: '0' }), HOSTS, owner, true, NOW)).toEqual({
      ok: false,
      error: 'invalid_limits',
      fields: ['maxAmountPerPayment'],
    });
  });

  it.each(['0', '1', '45', '91'])('rejects days=%s as invalid limits naming validity', async (days) => {
    const [agent, owner] = [await newDid(), await newDid()];
    expect(prepareConnectOffer(payloadFor(agent, { days }), HOSTS, owner, true, NOW)).toEqual({
      ok: false,
      error: 'invalid_limits',
      fields: ['validity'],
    });
  });

  it.each([7, 30, 90])('accepts days=%i and derives notAfter = now + days', async (days) => {
    const [agent, owner] = [await newDid(), await newDid()];
    const r = prepareConnectOffer(payloadFor(agent, { days: String(days) }), HOSTS, owner, true, NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.proposedLimits).toMatchObject({ notBefore: NOW, notAfter: NOW + days * DAY });
  });
});

describe('validateConnectForm', () => {
  const form = {
    action: 'x402.pay',
    counterparty: 'https://shop.example',
    maxAmountPerPayment: 20000,
    maxAmountPerDay: 100000,
    payerAddress: `0x${'a'.repeat(40)}`,
    notBefore: NOW,
    notAfter: NOW + 30 * DAY,
  } as const;


  it('derives notBefore = now and notAfter = now + days, ignoring any dates in the form', () => {
    const r = validateConnectForm({ ...form, notBefore: 1, notAfter: Number.NaN }, NOW, 30);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toMatchObject({ notBefore: NOW, notAfter: NOW + 30 * DAY });
  });

  it('names only validity when the days are not 7, 30 or 90', () => {
    for (const days of [0, 1, 45, 91, Number.NaN]) {
      expect(validateConnectForm(form, NOW, days)).toEqual({ ok: false, error: { fields: ['validity'] } });
    }
  });

  it('keeps the validateMandateForm field names', () => {
    const r = validateConnectForm({ ...form, maxAmountPerDay: 1 }, NOW, 30);
    expect(r).toEqual({ ok: false, error: { fields: ['maxAmountPerDay'] } });
  });
});
