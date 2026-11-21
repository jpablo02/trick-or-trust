import { issueMandate, signChallenge } from '@trick-or-trust/seal';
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

export type MandateField = 'action' | 'counterparty' | 'maxDurationMinutes' | 'notBefore' | 'notAfter';

/** The values the Owner entered. Instants are epoch milliseconds. */
export interface MandateForm {
  action: string;
  counterparty: string;
  maxDurationMinutes: number;
  notBefore: number;
  notAfter: number;
}

/** Every failing field is named. */
export interface MandateFormError {
  fields: MandateField[];
}

/** One explicit confirmation per limit field, plus the extra one for an unbound agent. */
export interface Confirmations {
  action: boolean;
  counterparty: boolean;
  maxDurationMinutes: boolean;
  notBefore: boolean;
  notAfter: boolean;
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

export function validateMandateForm(form: MandateForm, now: number): Result<MandateLimits, MandateFormError> {
  const fields: MandateField[] = [];
  if (!isText(form.action)) fields.push('action');
  if (!isText(form.counterparty)) fields.push('counterparty');
  const d = form.maxDurationMinutes;
  if (!Number.isInteger(d) || d < MIN_DURATION_MINUTES || d > MAX_DURATION_MINUTES) fields.push('maxDurationMinutes');
  const beforeOk = isInstant(form.notBefore);
  if (!beforeOk) fields.push('notBefore');
  if (!isInstant(form.notAfter) || (beforeOk && form.notAfter <= form.notBefore) || form.notAfter <= now) {
    fields.push('notAfter');
  }
  if (fields.length > 0) return { ok: false, error: { fields } };
  return {
    ok: true,
    value: {
      action: form.action,
      counterparty: form.counterparty,
      maxDurationMinutes: d,
      notBefore: form.notBefore,
      notAfter: form.notAfter,
    },
  };
}

function allConfirmed(c: Confirmations, unbound: boolean): boolean {
  const five =
    c.action === true &&
    c.counterparty === true &&
    c.maxDurationMinutes === true &&
    c.notBefore === true &&
    c.notAfter === true;
  return five && (!unbound || c.unboundAgent === true);
}

/**
 * One Owner decision: approves the challenge and issues a mandate for the requesting agent
 * under one two-step grant. Nothing is released or stored unless both signatures succeed.
 */
export async function approveChallengeWithMandate(
  args: { challenge: PendingChallenge; agentDid: string; limits: MandateLimits; confirmations: Confirmations },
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
  if (!allConfirmed(confirmations, !bound)) return fail({ code: 'not_confirmed' });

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
