import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DAY_MS,
  PAYMENT_FIELD_NAMES,
  PAY_NOW,
  PAY_OFFER_ID,
  PAY_PAYER,
  PAY_RELAY,
  decodedParts,
  newAgentDid,
  paymentRig,
  validPaymentForm,
} from '../testing/payment-mandate.js';
import { MAX_PAYMENT_UNITS } from '@trick-or-trust/seal';
import { allConfirmed, mandateFieldsFor, validateMandateForm } from './mandate.js';
import type { Confirmations, MandateField, PaymentMandateForm } from './mandate.js';
import { deliverMandate } from './mandate-offer.js';
const RUNS = 100;
const accepted = (async () => new Response(null, { status: 202 })) as unknown as typeof fetch;
const fieldFlags = fc.record({
  action: fc.boolean(),
  counterparty: fc.boolean(),
  maxAmountPerPayment: fc.boolean(),
  maxAmountPerDay: fc.boolean(),
  payerAddress: fc.boolean(),
  notBefore: fc.boolean(),
  notAfter: fc.boolean(),
  /** Never required for a payment: confirming it or not changes nothing. */
  maxDurationMinutes: fc.boolean(),
});
const validForm = fc
  .record({
    perPayment: fc.integer({ min: 1, max: 10_000_000 }),
    extra: fc.integer({ min: 0, max: 10_000_000 }),
    span: fc.integer({ min: 1, max: 30 }),
    payer: fc.stringMatching(/^[0-9a-fA-F]{40}$/),
  })
  .map((f) =>
    validPaymentForm({
      maxAmountPerPayment: f.perPayment,
      maxAmountPerDay: Math.min(MAX_PAYMENT_UNITS, f.perPayment + f.extra),
      payerAddress: `0x${f.payer}`,
      notAfter: PAY_NOW + f.span * DAY_MS,
    }),
  );
// Feature: agent-payments, Property 24: Wallet confirmations
describe('Feature: agent-payments, Property 24: Wallet confirmations', () => {
  it('signs a payment mandate iff every payment field is confirmed, and never sends maxDurationMinutes', async () => {
    const offer = { agentDid: await newAgentDid(), relayOrigin: PAY_RELAY, offerId: PAY_OFFER_ID, payerAddress: PAY_PAYER };
    await fc.assert(
      fc.asyncProperty(fieldFlags, validForm, async (flags, form) => {
        const rig = await paymentRig();
        const expected = PAYMENT_FIELD_NAMES.every((f) => flags[f]);
        const confirmations: Confirmations = { ...flags };
        const r = await deliverMandate(offer, form, confirmations, { ...rig, fetch: accepted });
        expect(r.ok).toBe(expected);
        if (expected) {
          expect(rig.request).toHaveBeenCalledTimes(1);
          expect(r.ok && Object.keys(r.value.limits)).not.toContain('maxDurationMinutes');
          if (r.ok) for (const part of decodedParts(r.value.credential)) expect(part).not.toContain('maxDurationMinutes');
          expect(await rig.store.listMandates()).toHaveLength(1);
        } else {
          expect(r).toEqual({ ok: false, error: { code: 'not_confirmed' } });
          expect(rig.request).not.toHaveBeenCalled();
          expect(await rig.store.listMandates()).toEqual([]);
        }
      }),
      { numRuns: RUNS },
    );
  });
  it('never signs an invalid payment form, even with every field confirmed, and names the failing field', async () => {
    const offer = { agentDid: await newAgentDid(), relayOrigin: PAY_RELAY, offerId: PAY_OFFER_ID, payerAddress: PAY_PAYER };
    const all: Confirmations = {
      action: true,
      counterparty: true,
      maxDurationMinutes: true,
      notBefore: true,
      notAfter: true,
      maxAmountPerPayment: true,
      maxAmountPerDay: true,
      payerAddress: true,
    };
    const broken: fc.Arbitrary<{ form: PaymentMandateForm; field: MandateField }> = validForm.chain((f) =>
      fc.oneof(
        fc.constantFrom(0, -1, MAX_PAYMENT_UNITS + 1, 1.5, Number.NaN).map((v) => ({
          form: { ...f, maxAmountPerPayment: v },
          field: 'maxAmountPerPayment' as MandateField,
        })),
        fc.integer({ min: 0, max: f.maxAmountPerPayment - 1 }).map((v) => ({
          form: { ...f, maxAmountPerDay: v },
          field: 'maxAmountPerDay' as MandateField,
        })),
        fc.constantFrom('', '0x12', `0x${'g'.repeat(40)}`, `${'a'.repeat(42)}`).map((v) => ({
          form: { ...f, payerAddress: v },
          field: 'payerAddress' as MandateField,
        })),
        fc.constantFrom('', 'shop.example', 'https://shop.example/path', 'ftp://shop.example', 'https://u:p@shop.example', 'HTTPS://Shop.example').map((v) => ({
          form: { ...f, counterparty: v },
          field: 'counterparty' as MandateField,
        })),
        fc.integer({ min: 0, max: DAY_MS }).map((back) => ({
          form: { ...f, notAfter: f.notBefore - back },
          field: 'notAfter' as MandateField,
        })),
        fc.constantFrom(0, -5, Number.NaN).map((v) => ({
          form: { ...f, notBefore: v },
          field: 'notBefore' as MandateField,
        })),
      ),
    );
    await fc.assert(
      fc.asyncProperty(broken, async ({ form, field }) => {
        const rig = await paymentRig();
        const r = await deliverMandate(offer, form, all, { ...rig, fetch: accepted });
        expect(r.ok).toBe(false);
        if (r.ok || r.error.code !== 'invalid_form') throw new Error('expected invalid_form');
        expect(r.error.fields).toContain(field);
        expect(r.error.fields).not.toContain('maxDurationMinutes');
        expect(rig.request).not.toHaveBeenCalled();
        expect(await rig.store.listMandates()).toEqual([]);
      }),
      { numRuns: RUNS },
    );
  });
  it('validateMandateForm keeps only the payment fields and agrees with the field list', () => {
    fc.assert(
      fc.property(validForm, fc.integer({ min: 1, max: 1440 }), (form, minutes) => {
        const withStray = { ...form, maxDurationMinutes: minutes } as never;
        const r = validateMandateForm(withStray, PAY_NOW);
        expect(r.ok).toBe(true);
        if (r.ok) {
          expect(Object.keys(r.value).sort()).toEqual([...PAYMENT_FIELD_NAMES].sort());
        }
        expect(mandateFieldsFor(form.action)).toEqual(PAYMENT_FIELD_NAMES);
        expect(mandateFieldsFor('book')).not.toContain('maxAmountPerPayment');
      }),
      { numRuns: RUNS },
    );
  });
  it('allConfirmed needs the unbound-agent box only when asked', () => {
    fc.assert(
      fc.property(fieldFlags, fc.boolean(), fc.boolean(), (flags, unbound, box) => {
        const c: Confirmations = { ...flags, unboundAgent: box };
        const fields = PAYMENT_FIELD_NAMES.every((f) => flags[f]);
        expect(allConfirmed({ action: 'x402.pay' }, c, unbound)).toBe(fields && (!unbound || box));
      }),
      { numRuns: RUNS },
    );
  });
});
