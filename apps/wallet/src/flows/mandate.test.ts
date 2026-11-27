import { describe, expect, it, vi } from 'vitest';
import { PAYMENT_ACTION, jwkToDid } from '@trick-or-trust/seal';
import type { PublicJwk } from '@trick-or-trust/seal';
import { MemoryKeyStore } from '../store/memory-store.js';
import { createUnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import { createWebAuthnDouble, deterministicPrf } from '../testing/webauthn-double.js';
import { receiveChallenge } from './challenge.js';
import type { SigningDeps } from './deps.js';
import { approveChallengeWithMandate, mandateFieldsFor, validateMandateForm } from './mandate.js';
import type { Confirmations, MandateForm, PaymentMandateForm } from './mandate.js';
import { runSetup } from './setup.js';

const NOW = 1_000_000;
const raw = { nonce: 'n-1', audience: 'clinic', purpose: 'book', expiresAt: NOW + 60_000 };
const form: MandateForm = {
  action: 'book',
  counterparty: 'clinic',
  maxDurationMinutes: 60,
  notBefore: NOW,
  notAfter: NOW + 3_600_000,
};
const five: Confirmations = { action: true, counterparty: true, maxDurationMinutes: true, notBefore: true, notAfter: true };
const unboundOk: Confirmations = { ...five, unboundAgent: true };

async function newAgentDid(): Promise<string> {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as PublicJwk);
  if (!r.ok) throw new Error('did');
  return r.value;
}

async function setup() {
  const store = new MemoryKeyStore();
  const port = createWebAuthnDouble({ prfOutput: deterministicPrf('a') });
  const clock = () => NOW;
  await runSetup({
    port,
    store,
    clock,
    origin: 'https://wallet.test',
    rpId: 'wallet.test',
    checkPlatform: async () => ({ ok: true as const }),
  });
  const ledger = new GrantLedger();
  const gate = createUnlockGate({ port, store, ledger, clock, origin: 'https://wallet.test' });
  const deps: SigningDeps = { gate, ledger, store, clock };
  const r = await receiveChallenge(raw, deps);
  if (!r.ok) throw new Error('unexpected');
  const agentDid = await newAgentDid();
  const args = (over: Partial<{ limits: MandateForm; confirmations: Confirmations; agentDid: string }> = {}) => ({
    challenge: r.value,
    agentDid,
    limits: form,
    confirmations: unboundOk,
    ...over,
  });
  return { deps, store, port, ledger, gate, args };
}

async function expectNothingStored(store: MemoryKeyStore) {
  expect(await store.listMandates()).toEqual([]);
  expect((await store.getChallenge('n-1'))?.state).toBe('pending');
  expect(await store.listActivity()).toEqual([]);
}

describe('mandate form', () => {
  it('accepts a prefilled form', () => {
    const r = validateMandateForm(form, NOW);
    expect(r.ok && r.value).toEqual(form);
  });

  it('names every empty or invalid field', () => {
    const empty = validateMandateForm(
      { action: '', counterparty: '', maxDurationMinutes: Number.NaN, notBefore: 0, notAfter: 0 },
      NOW,
    );
    expect(!empty.ok && empty.error.fields).toEqual([
      'action',
      'counterparty',
      'maxDurationMinutes',
      'notBefore',
      'notAfter',
    ]);
  });

  it('enforces duration bounds and date ordering', () => {
    const f = (o: Partial<MandateForm>) => {
      const r = validateMandateForm({ ...form, ...o }, NOW);
      return r.ok ? [] : r.error.fields;
    };
    expect(f({ maxDurationMinutes: 1 })).toEqual([]);
    expect(f({ maxDurationMinutes: 1440 })).toEqual([]);
    expect(f({ maxDurationMinutes: 0 })).toEqual(['maxDurationMinutes']);
    expect(f({ maxDurationMinutes: 1441 })).toEqual(['maxDurationMinutes']);
    expect(f({ maxDurationMinutes: 1.5 })).toEqual(['maxDurationMinutes']);
    expect(f({ notAfter: form.notBefore })).toEqual(['notAfter']);
    expect(f({ notBefore: NOW + 10, notAfter: NOW + 5 })).toEqual(['notAfter']);
  });

  it('rejects a notAfter in the past', () => {
    const r = validateMandateForm({ ...form, notBefore: 1, notAfter: NOW }, NOW);
    expect(!r.ok && r.error.fields).toEqual(['notAfter']);
  });
});

describe('approveChallengeWithMandate', () => {
  it('uses one Passkey prompt for approve plus mandate and stores everything', async () => {
    const { deps, store, port, ledger, args } = await setup();
    const prompts = port.getCalls.length;
    const release = vi.spyOn(ledger, 'release');
    const r = await approveChallengeWithMandate(args(), deps);
    expect(r.ok).toBe(true);
    expect(port.getCalls.length - prompts).toBe(1);
    expect(release).toHaveBeenCalled();
    if (!r.ok) return;
    expect(r.value.response.jws.split('.').length).toBe(3);
    expect(r.value.mandate.expiresAt).toBe(form.notAfter);
    expect(r.value.mandate.limits).toEqual(form);
    expect(await store.listMandates()).toEqual([r.value.mandate]);
    expect((await store.getChallenge('n-1'))?.state).toBe('approved');
    expect((await store.listActivity()).length).toBe(1);
  });

  it.each([1, 2])('releases the grant and stores nothing when signature %i fails', async (n) => {
    const { deps, store, ledger, args } = await setup();
    const real = ledger.take.bind(ledger);
    let calls = 0;
    vi.spyOn(ledger, 'take').mockImplementation((...a) => {
      calls += 1;
      return calls === n ? { ok: false, reason: 'expired' } : real(...a);
    });
    const release = vi.spyOn(ledger, 'release');
    const r = await approveChallengeWithMandate(args(), deps);
    // The Seal reports a failing Signer as a rejected result for the mandate step.
    expect(!r.ok && r.error.code).toBe(n === 1 ? 'signing_failed' : 'seal_rejected');
    expect(release).toHaveBeenCalled();
    await expectNothingStored(store);
  });

  it('has no confirmation, no gate call: every missing confirmation is not_confirmed', async () => {
    const { deps, store, gate, args } = await setup();
    const spy = vi.spyOn(gate, 'request');
    const fields = ['action', 'counterparty', 'maxDurationMinutes', 'notBefore', 'notAfter'] as const;
    for (const f of fields) {
      const r = await approveChallengeWithMandate(args({ confirmations: { ...unboundOk, [f]: false } }), deps);
      expect(!r.ok && r.error.code).toBe('not_confirmed');
    }
    const none = await approveChallengeWithMandate(
      args({ confirmations: { action: false, counterparty: false, maxDurationMinutes: false, notBefore: false, notAfter: false } }),
      deps,
    );
    expect(!none.ok && none.error.code).toBe('not_confirmed');
    expect(spy).not.toHaveBeenCalled();
    await expectNothingStored(store);
  });

  it('needs a second confirmation for an unbound agent, but not for a bound one', async () => {
    const { deps, store, gate, args } = await setup();
    const spy = vi.spyOn(gate, 'request');
    const agentDid = (await newAgentDid()) as never;
    const denied = await approveChallengeWithMandate(args({ confirmations: five }), deps);
    expect(!denied.ok && denied.error.code).toBe('not_confirmed');
    expect(spy).not.toHaveBeenCalled();

    const a = args();
    await store.putBinding({ agentDid: a.agentDid, credential: 'x', createdAt: NOW, expiresAt: NOW + 1e9 } as never);
    const bound = await approveChallengeWithMandate({ ...a, confirmations: five }, deps);
    expect(bound.ok).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    void agentDid;
  });

  it('keeps the form and asks nothing when the form is invalid', async () => {
    const { deps, store, gate, args } = await setup();
    const spy = vi.spyOn(gate, 'request');
    const r = await approveChallengeWithMandate(args({ limits: { ...form, maxDurationMinutes: 0, action: '' } }), deps);
    expect(!r.ok && r.error).toEqual({ code: 'invalid_form', fields: ['action', 'maxDurationMinutes'] });
    expect(spy).not.toHaveBeenCalled();
    await expectNothingStored(store);
  });

  it('shows the Seal reason and stores nothing when the Seal rejects the mandate', async () => {
    const { deps, store, ledger, args } = await setup();
    const release = vi.spyOn(ledger, 'release');
    const r = await approveChallengeWithMandate(args({ agentDid: 'did:jwk:not-valid' }), deps);
    expect(!r.ok && r.error.code).toBe('seal_rejected');
    expect(!r.ok && r.error.code === 'seal_rejected' && r.error.reason.length > 0).toBe(true);
    expect(release).toHaveBeenCalled();
    await expectNothingStored(store);
  });

  it('keeps the challenge pending and allows a retry with the same values after a gate failure', async () => {
    const { deps, store, port, args } = await setup();
    const input = args();
    const before = structuredClone(input.limits);
    port.settings.outcome = 'cancel';
    const r = await approveChallengeWithMandate(input, deps);
    expect(!r.ok && r.error.code).toBe('unlock_denied');
    expect(input.limits).toEqual(before);
    expect(input.confirmations).toEqual(unboundOk);
    await expectNothingStored(store);
    port.settings.outcome = 'ok';
    expect((await approveChallengeWithMandate(input, deps)).ok).toBe(true);
  });
});

const payForm = (over: Partial<PaymentMandateForm> = {}): PaymentMandateForm => ({
  action: PAYMENT_ACTION,
  counterparty: 'https://shop.example',
  maxAmountPerPayment: 50_000,
  maxAmountPerDay: 200_000,
  payerAddress: `0x${'ab'.repeat(20)}`,
  notBefore: NOW,
  notAfter: NOW + 3_600_000,
  ...over,
});
const payConfirmed: Confirmations = {
  action: true,
  counterparty: true,
  maxDurationMinutes: false,
  notBefore: true,
  notAfter: true,
  maxAmountPerPayment: true,
  maxAmountPerDay: true,
  payerAddress: true,
  unboundAgent: true,
};
describe('payment mandate form', () => {
  it('accepts a valid payment form through the Seal and keeps only payment fields', () => {
    const r = validateMandateForm(payForm(), NOW);
    expect(r).toEqual({ ok: true, value: payForm() });
    const stray = validateMandateForm({ ...payForm(), maxDurationMinutes: 60 } as never, NOW);
    expect(stray).toEqual({ ok: true, value: payForm() });
  });
  it('names every failing payment field', () => {
    const bad = validateMandateForm(
      payForm({
        counterparty: 'https://shop.example/menu',
        maxAmountPerPayment: 0,
        maxAmountPerDay: 1,
        payerAddress: '0x12',
        notBefore: 0,
        notAfter: NOW - 1,
      }),
      NOW,
    );
    expect(!bad.ok && bad.error.fields).toEqual([
      'counterparty',
      'maxAmountPerPayment',
      'payerAddress',
      'notBefore',
      'notAfter',
    ]);
  });
  it('requires the daily limit to be at least the per-payment limit', () => {
    const r = validateMandateForm(payForm({ maxAmountPerPayment: 100, maxAmountPerDay: 99 }), NOW);
    expect(!r.ok && r.error.fields).toEqual(['maxAmountPerDay']);
    expect(validateMandateForm(payForm({ maxAmountPerPayment: 100, maxAmountPerDay: 100 }), NOW).ok).toBe(true);
  });
  it('selects the fields by action and asks for no duration on a payment', () => {
    expect(mandateFieldsFor(PAYMENT_ACTION)).not.toContain('maxDurationMinutes');
    expect(mandateFieldsFor('book')).toEqual(['action', 'counterparty', 'maxDurationMinutes', 'notBefore', 'notAfter']);
  });
  it('approves a challenge with a payment mandate only when all seven fields are confirmed', async () => {
    const { deps, store, gate, args } = await setup();
    const spy = vi.spyOn(gate, 'request');
    for (const f of ['action', 'counterparty', 'maxAmountPerPayment', 'maxAmountPerDay', 'payerAddress', 'notBefore', 'notAfter'] as const) {
      const r = await approveChallengeWithMandate(args({ limits: payForm(), confirmations: { ...payConfirmed, [f]: false } }), deps);
      expect(!r.ok && r.error.code, f).toBe('not_confirmed');
    }
    // Five action confirmations are not enough for a payment mandate.
    const old = await approveChallengeWithMandate(args({ limits: payForm(), confirmations: unboundOk }), deps);
    expect(!old.ok && old.error.code).toBe('not_confirmed');
    expect(spy).not.toHaveBeenCalled();
    await expectNothingStored(store);
    const ok = await approveChallengeWithMandate(args({ limits: payForm(), confirmations: payConfirmed }), deps);
    expect(ok.ok).toBe(true);
    expect(ok.ok && ok.value.mandate.limits).toEqual(payForm());
  });
});
