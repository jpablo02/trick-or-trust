import { PAYMENT_ACTION, canonicalOrigin, issueMandate, signChallenge, validateMandateLimits } from '@trick-or-trust/seal';
import type { ChallengeResponse, MandateLimits } from '@trick-or-trust/seal';
import { createOwnerSigner } from '../signer.js';
import type { StoredMandate } from '../store/types.js';
import type { UnlockDenial } from '../unlock/gate.js';
import { checkChallengeOpen, recordOutcome } from './challenge.js';
import type { ChallengeErrorCode, PendingChallenge } from './challenge.js';
import type { SigningDeps } from './deps.js';
export const MIN_DURATION_MINUTES = 1;
export const MAX_DURATION_MINUTES = 1440;
const MAX_FIELD = 256;
export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };
export type ActionMandateField = 'action' | 'counterparty' | 'maxDurationMinutes' | 'notBefore' | 'notAfter';
export type PaymentMandateField =
  | 'action'
  | 'counterparty'
  | 'maxAmountPerPayment'
  | 'maxAmountPerDay'
  | 'payerAddress'
  | 'notBefore'
  | 'notAfter';
export type MandateField = ActionMandateField | PaymentMandateField;
/** The fields shown and confirmed for an action mandate, in screen order. */
export const ACTION_MANDATE_FIELDS: readonly ActionMandateField[] = [
  'action',
  'counterparty',
  'maxDurationMinutes',
  'notBefore',
  'notAfter',
];
/** The fields shown and confirmed for a payment mandate, in screen order. It has no `maxDurationMinutes`. */
export const PAYMENT_MANDATE_FIELDS: readonly PaymentMandateField[] = [
  'action',
  'counterparty',
  'maxAmountPerPayment',
  'maxAmountPerDay',
  'payerAddress',
  'notBefore',
  'notAfter',
];
/** True when `action` selects the payment shape (the same rule the Seal uses). */
export const isPaymentAction = (action: unknown): boolean => action === PAYMENT_ACTION;
/** The fields that need an explicit confirmation for a mandate with this action. */
export function mandateFieldsFor(action: unknown): readonly MandateField[] {
  return isPaymentAction(action) ? PAYMENT_MANDATE_FIELDS : ACTION_MANDATE_FIELDS;
}
/** The values the Owner entered for an action mandate. Instants are epoch milliseconds. */
export interface ActionMandateForm {
  action: string;
  counterparty: string;
  maxDurationMinutes: number;
  notBefore: number;
  notAfter: number;
}
/** The values the Owner entered for a payment mandate. Amounts are integers in USDC base units. */
export interface PaymentMandateForm {
  action: typeof PAYMENT_ACTION;
  /** The canonical origin of the shop. */
  counterparty: string;
  maxAmountPerPayment: number;
  maxAmountPerDay: number;
  payerAddress: string;
  notBefore: number;
  notAfter: number;
}
export type MandateForm = ActionMandateForm | PaymentMandateForm;
/** True for a form that selects the payment shape. */
export function isPaymentForm(form: MandateForm): form is PaymentMandateForm {
  return isPaymentAction(form.action);
}
/** Every failing field is named. */
export interface MandateFormError {
  fields: MandateField[];
}
/**
 * One explicit confirmation per limit field, plus the extra one for an unbound agent.
 * The three payment fields are optional so an action mandate needs none of them.
 */
export interface Confirmations {
  action: boolean;
  counterparty: boolean;
  maxDurationMinutes: boolean;
  notBefore: boolean;
  notAfter: boolean;
  maxAmountPerPayment?: boolean;
  maxAmountPerDay?: boolean;
  payerAddress?: boolean;
  unboundAgent?: boolean;
}
export type MandateFlowError =
  | { code: 'invalid_form'; fields: MandateField[] }
  | { code: 'not_confirmed' }
  | { code: ChallengeErrorCode; reason?: string }
  | { code: 'unlock_denied'; reason: UnlockDenial | string }
  | { code: 'seal_rejected'; reason: string }
  | { code: 'not_saved' };
const isText = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= MAX_FIELD;
const isInstant = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const MAX_UNITS = 1_000_000_000;
const isUnits = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 && v <= MAX_UNITS;
function dateFields(form: { notBefore: unknown; notAfter: unknown }, now: number, fields: MandateField[]): void {
  const beforeOk = isInstant(form.notBefore);
  if (!beforeOk) fields.push('notBefore');
  const after = form.notAfter;
  if (!isInstant(after) || (beforeOk && after <= (form.notBefore as number)) || after <= now) fields.push('notAfter');
}
/**
 * Names every failing field, then lets the Seal decide (`validateMandateLimits`). Only the fields of the
 * selected shape reach the Seal, so a payment mandate never carries `maxDurationMinutes`.
 */
export function validateMandateForm(form: MandateForm, now: number): Result<MandateLimits, MandateFormError> {
  const fields: MandateField[] = [];
  let candidate: Record<string, unknown>;
  if (isPaymentForm(form)) {
    const origin = typeof form.counterparty === 'string' ? canonicalOrigin(form.counterparty) : undefined;
    if (origin === undefined || !origin.ok || origin.value !== form.counterparty) fields.push('counterparty');
    if (!isUnits(form.maxAmountPerPayment)) fields.push('maxAmountPerPayment');
    if (!isUnits(form.maxAmountPerDay) || (isUnits(form.maxAmountPerPayment) && form.maxAmountPerDay < form.maxAmountPerPayment)) {
      fields.push('maxAmountPerDay');
    }
    if (typeof form.payerAddress !== 'string' || !ADDRESS.test(form.payerAddress)) fields.push('payerAddress');
    dateFields(form, now, fields);
    candidate = {
      action: PAYMENT_ACTION,
      counterparty: form.counterparty,
      maxAmountPerPayment: form.maxAmountPerPayment,
      maxAmountPerDay: form.maxAmountPerDay,
      payerAddress: form.payerAddress,
      notBefore: form.notBefore,
      notAfter: form.notAfter,
    };
  } else {
    if (!isText(form.action)) fields.push('action');
    if (!isText(form.counterparty)) fields.push('counterparty');
    const d = form.maxDurationMinutes;
    if (!Number.isInteger(d) || d < MIN_DURATION_MINUTES || d > MAX_DURATION_MINUTES) fields.push('maxDurationMinutes');
    dateFields(form, now, fields);
    candidate = {
      action: form.action,
      counterparty: form.counterparty,
      maxDurationMinutes: d,
      notBefore: form.notBefore,
      notAfter: form.notAfter,
    };
  }
  if (fields.length > 0) return { ok: false, error: { fields } };
  const sealed = validateMandateLimits(candidate);
  if (!sealed.ok) return { ok: false, error: { fields: [...mandateFieldsFor(candidate['action'])] } };
  return { ok: true, value: sealed.value };
}
/**
 * True when every field of the form's shape is confirmed (and the unbound-agent box when needed).
 * A payment mandate never asks for `maxDurationMinutes`.
 */
export function allConfirmed(form: Pick<MandateForm, 'action'>, c: Confirmations, unbound: boolean): boolean {
  const fieldsOk = mandateFieldsFor(form.action).every((f) => c[f] === true);
  return fieldsOk && (!unbound || c.unboundAgent === true);
}
/**
 * One Owner decision: approves the challenge and issues a mandate for the requesting agent
 * under one two-step grant. Nothing is released or stored unless both signatures succeed.
 */
export async function approveChallengeWithMandate(
  args: { challenge: PendingChallenge; agentDid: string; limits: MandateForm; confirmations: Confirmations },
  deps: SigningDeps,
): Promise<Result<{ response: ChallengeResponse; mandate: StoredMandate }, MandateFlowError>> {
  const { challenge, agentDid, limits, confirmations } = args;
  const { gate, ledger, store, clock } = deps;
  const fail = (error: MandateFlowError): { ok: false; error: MandateFlowError } => ({ ok: false, error });
  const form = validateMandateForm(limits, clock());
  if (!form.ok) return fail({ code: 'invalid_form', fields: form.error.fields });
  let bound: boolean;
  try {
    bound = (await store.listBindings()).some((b) => b.agentDid === agentDid);
  } catch {
    return fail({ code: 'store_failed' });
  }
  if (!allConfirmed(form.value, confirmations, !bound)) return fail({ code: 'not_confirmed' });
  const open = await checkChallengeOpen(challenge, deps);
  if (!open.ok) return fail(open.error);
  const unlocked = await gate.request(['challenge', 'mandate']);
  if (!unlocked.ok) return fail({ code: 'unlock_denied', reason: unlocked.reason });
  const grant = unlocked.grant;
  try {
    let response: ChallengeResponse;
    let issued: { credential: string; id: string };
    try {
      const first = await createOwnerSigner({ grant, step: 'challenge', ledger, store, clock });
      const signed = await signChallenge({ ownerKey: first, challenge });
      if (!signed.ok) return fail({ code: 'signing_failed', reason: signed.reason });
      response = signed.value;
      const second = await createOwnerSigner({ grant, step: 'mandate', ledger, store, clock });
      const m = await issueMandate({ ownerKey: second, agentDid, limits: form.value, expiresAt: form.value.notAfter }, { clock });
      if (!m.ok) return fail({ code: 'seal_rejected', reason: m.reason });
      issued = m.value;
    } catch {
      return fail({ code: 'signing_failed' });
    }
    const mandate: StoredMandate = {
      id: issued.id,
      agentDid: agentDid as StoredMandate['agentDid'],
      limits: form.value,
      expiresAt: form.value.notAfter,
      credential: issued.credential,
      createdAt: clock(),
    };
    try {
      await store.putMandate(mandate);
    } catch {
      return fail({ code: 'not_saved' });
    }
    // The store has no cross-store transaction, so the mandate is written first and
    // removed again if the outcome write fails. The response is released only after both.
    const written = await recordOutcome(challenge, 'approved', deps);
    if (written !== 'recorded') {
      try {
        await store.deleteMandate(mandate.id);
      } catch {
        /* best effort */
      }
      return fail(written === 'not_pending' ? { code: 'already_decided' } : { code: 'store_failed' });
    }
    return { ok: true, value: { response, mandate } };
  } finally {
    ledger.release(grant);
  }
}
