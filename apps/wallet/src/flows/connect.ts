import { decodeConnectPayload } from '@trick-or-trust/guard/wire';
import type { ConnectPayload } from '@trick-or-trust/guard/wire';
import { PAYMENT_ACTION, createPersonPresentation, issueMandate, jwkToDid } from '@trick-or-trust/seal';
import type { Did, MandateLimits } from '@trick-or-trust/seal';
import { HostNotAllowedError } from '../hosts.js';
import { createOwnerSigner } from '../signer.js';
import type { StoredBinding, StoredMandate } from '../store/types.js';
import type { UnlockDenial } from '../unlock/gate.js';
import type { Grant, GrantSteps } from '../unlock/grant-ledger.js';
import { RELAY_TIMEOUT_MS } from './bind-agent.js';
import { issueOwnerBinding } from './binding.js';
import type { BindingFlowError, Result } from './binding.js';
import type { SigningDeps } from './deps.js';
import { validateMandateForm } from './mandate.js';
import type { MandateField, PaymentMandateForm } from './mandate.js';
import { buildDeliveryCredential, findSharablePerson } from './mandate-offer.js';
import type { DeliveryReport } from './mandate-offer.js';
import type { PublishDeps, PublishOutcome } from './publish-revocations.js';
import { firstListDue, publishOnFirstMandate } from './revocation-triggers.js';

const DAY_MS = 86_400_000;
/** The validity choices of the Connect path, in days. The Owner picks one; there is no free input. */
export const CONNECT_DAYS = [7, 30, 90] as const;
export type ConnectDays = (typeof CONNECT_DAYS)[number];
export const DEFAULT_CONNECT_DAYS: ConnectDays = 90;

/** A form field, or `validity` (the Connect choice of 7, 30 or 90 days). */
export type ConnectField = MandateField | 'validity';
export interface ConnectFormError {
  fields: ConnectField[];
}

/** A decoded and validated Connect_Payload (Requirements 6.7, 6.9, 6.12, 6.13). */
export interface ConnectOffer {
  agentDid: Did;
  relayOrigin: string;
  bindingOfferId: string;
  mandateOfferId: string;
  payerAddress: string;
  /** The agent's proposal: the Owner reviews it before anything is signed. */
  proposedLimits: PaymentMandateForm;
  /** Present only when the payload carries all three push fields. `secret` stays in the Wallet. */
  push?: { id: string; vapidKey: string; secret: string };
}

export type ConnectOfferError =
  | 'invalid_qr'
  | 'host_not_allowed'
  | 'no_owner'
  | 'own_key'
  | 'no_person'
  | 'invalid_limits';

/** `fields` names every invalid field; `validity` when the days are not 7, 30 or 90. */
export type PrepareConnectResult =
  | { ok: true; value: ConnectOffer }
  | { ok: false; error: Exclude<ConnectOfferError, 'invalid_limits'> }
  | { ok: false; error: 'invalid_limits'; fields: ConnectField[] };

export const isConnectDays = (v: unknown): v is ConnectDays => v === 7 || v === 30 || v === 90;

/** The validity in days that a payload proposes (NaN when the text is not a whole number). */
function daysOf(payload: ConnectPayload): number {
  return /^\d+$/.test(payload.days) ? Number(payload.days) : Number.NaN;
}

/**
 * The payment form the payload proposes: the mandate starts `now` and lasts the proposed days.
 * Every value is untrusted text, so each amount goes through `Number` and is checked by the validators.
 * With a validity other than 7, 30 or 90 the end date is NaN, so nothing downstream can sign it.
 */
export function proposedLimitsFrom(payload: ConnectPayload, now: number): PaymentMandateForm {
  const days = daysOf(payload);
  return {
    action: PAYMENT_ACTION,
    counterparty: payload.counterparty,
    maxAmountPerPayment: /^\d+$/.test(payload.maxPerPayment) ? Number(payload.maxPerPayment) : Number.NaN,
    maxAmountPerDay: /^\d+$/.test(payload.maxPerDay) ? Number(payload.maxPerDay) : Number.NaN,
    payerAddress: payload.payer,
    notBefore: now,
    notAfter: isConnectDays(days) ? now + days * DAY_MS : Number.NaN,
  };
}

/**
 * The Connect rules on top of `validateMandateForm` (unchanged): the validity must be 7, 30 or 90 days
 * (else only `validity` is named), and the dates are derived, never typed: `notBefore = now` and
 * `notAfter = now + days`, so the mandate end equals the binding expiry (Requirements 6.15, 10.10, 10.11).
 * Any dates in `form` are ignored.
 */
export function validateConnectForm(
  form: PaymentMandateForm,
  now: number,
  days: number,
): Result<MandateLimits, ConnectFormError> {
  if (!isConnectDays(days)) return { ok: false, error: { fields: ['validity'] } };
  return validateMandateForm({ ...form, notBefore: now, notAfter: now + days * DAY_MS }, now);
}

/**
 * Pure: no Relay contact and no unlock. Runs the host and own-key checks and the limits validation
 * (Requirements 6.7, 6.9, 6.11 to 6.13). The same function serves the "Try again" path (Requirement 6.14).
 */
export function prepareConnectOffer(
  payload: string,
  hosts: ReadonlySet<string>,
  ownerDid: Did | undefined,
  hasPerson: boolean,
  now: number,
): PrepareConnectResult {
  const decoded = decodeConnectPayload(payload);
  if (!decoded.ok) return { ok: false, error: 'invalid_qr' };
  const p = decoded.value;
  if (!hosts.has(p.relay)) return { ok: false, error: 'host_not_allowed' };
  if (ownerDid === undefined) return { ok: false, error: 'no_owner' };
  if (p.did === ownerDid) return { ok: false, error: 'own_key' };
  if (!hasPerson) return { ok: false, error: 'no_person' };
  const limits = proposedLimitsFrom(p, now);
  const checked = validateConnectForm(limits, now, daysOf(p));
  if (!checked.ok) return { ok: false, error: 'invalid_limits', fields: checked.error.fields };
  return {
    ok: true,
    value: {
      agentDid: p.did as Did,
      relayOrigin: p.relay,
      bindingOfferId: p.bindingId,
      mandateOfferId: p.mandateId,
      payerAddress: p.payer,
      proposedLimits: limits,
      ...(p.pushId !== undefined && p.vapidKey !== undefined && p.pushSecret !== undefined
        ? { push: { id: p.pushId, vapidKey: p.vapidKey, secret: p.pushSecret } }
        : {}),
    },
  };
}

export type DeliverConnectError =
  | { code: 'invalid_form'; fields: ConnectField[] }
  | { code: 'no_person' }
  | { code: 'unlock_denied'; reason: UnlockDenial | string }
  | { code: 'binding_not_signed'; cause: BindingFlowError }
  | { code: 'binding_rejected'; status: number }
  | { code: 'binding_unreachable' }
  | { code: 'mandate_not_signed'; cause: string }
  | { code: 'mandate_not_saved' }
  | { code: 'mandate_rejected'; status: number }
  | { code: 'mandate_unreachable' }
  | { code: 'host_not_allowed' };

export type DeliverConnectResult =
  | {
      ok: true;
      binding: StoredBinding;
      mandate: StoredMandate;
      report: DeliveryReport;
      /** Set when the first revocation list was due and publishing was tried. A failure keeps both credentials. */
      publish?: PublishOutcome;
    }
  | { ok: false; error: DeliverConnectError; bindingDelivered: boolean };

export interface DeliverConnectDeps extends SigningDeps {
  /** The host-guarded fetch from the app context. */
  fetch: typeof fetch;
  timeoutMs?: number;
  /** The Owner's "Share my name" choice, passed to the mandate delivery credential. */
  sharePerson?: boolean;
  /** The validity chosen on the Connect_Screen (7, 30 or 90): the lifetime of the binding and of the mandate. */
  validityDays: number;
  /** When set and the first list is due, the grant also covers the first revocation list. */
  publish?: PublishDeps;
}

type PostFailure = 'rejected' | 'unreachable' | 'host_not_allowed';

/** POSTs `{ credential }` to the Relay offer. 202 is the only success. Never throws. */
export async function postCredential(
  relayOrigin: string,
  offerId: string,
  credential: string,
  deps: Pick<DeliverConnectDeps, 'fetch' | 'timeoutMs'>,
): Promise<{ ok: true } | { ok: false; kind: PostFailure; status?: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), deps.timeoutMs ?? RELAY_TIMEOUT_MS);
  try {
    const response = await deps.fetch(`${relayOrigin}/v1/bindings/${encodeURIComponent(offerId)}/credential`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ credential }),
      signal: controller.signal,
    });
    return response.status === 202 ? { ok: true } : { ok: false, kind: 'rejected', status: response.status };
  } catch (error) {
    return { ok: false, kind: error instanceof HostNotAllowedError ? 'host_not_allowed' : 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

/** Signs the mandate, stores it, posts it, and removes it again when the Relay did not take it. */
async function signAndStoreMandate(
  offer: ConnectOffer,
  limits: MandateLimits,
  grant: Grant,
  deps: DeliverConnectDeps,
): Promise<Result<{ mandate: StoredMandate; report: DeliveryReport }, DeliverConnectError>> {
  const { ledger, store, clock } = deps;
  const fail = (error: DeliverConnectError): { ok: false; error: DeliverConnectError } => ({ ok: false, error });
  let issued: { credential: string; id: string };
  try {
    const signer = await createOwnerSigner({ grant, step: 'mandate', ledger, store, clock });
    const m = await issueMandate(
      { ownerKey: signer, agentDid: offer.agentDid, limits, expiresAt: limits.notAfter },
      { clock },
    );
    if (!m.ok) return fail({ code: 'mandate_not_signed', cause: m.reason });
    issued = m.value;
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return fail({ code: 'mandate_not_signed', cause: typeof code === 'string' ? code : 'sign_failed' });
  }
  const mandate: StoredMandate = {
    id: issued.id,
    agentDid: offer.agentDid,
    limits,
    expiresAt: limits.notAfter,
    credential: issued.credential,
    createdAt: clock(),
  };
  try {
    await store.putMandate(mandate);
  } catch {
    return fail({ code: 'mandate_not_saved' });
  }

  let delivery: { credential: string; report: DeliveryReport };
  try {
    const person = await findSharablePerson(store, clock());
    if (person === undefined) {
      delivery = buildDeliveryCredential(mandate.credential, undefined);
    } else if (deps.sharePerson !== true) {
      delivery = { credential: mandate.credential, report: { shared: false, notice: 'not_shared' } };
    } else {
      const p = await createPersonPresentation({ credential: person.token });
      delivery = buildDeliveryCredential(mandate.credential, p.ok ? p.value.presentation : undefined);
    }
  } catch {
    delivery = buildDeliveryCredential(mandate.credential, undefined);
  }

  const posted = await postCredential(offer.relayOrigin, offer.mandateOfferId, delivery.credential, deps);
  if (!posted.ok) {
    try {
      await store.deleteMandate(mandate.id);
    } catch {
      /* best effort: the store has no other way to report this */
    }
    if (posted.kind === 'host_not_allowed') return fail({ code: 'host_not_allowed' });
    if (posted.kind === 'unreachable') return fail({ code: 'mandate_unreachable' });
    return fail({ code: 'mandate_rejected', status: posted.status ?? 0 });
  }
  return { ok: true, value: { mandate, report: delivery.report } };
}

export type RetryConnectError =
  | DeliverConnectError
  | { code: 'no_owner' }
  | { code: 'own_key' }
  /** The Mandate_Offer expired or was already used: the Owner runs `ttt-pay mandate receive` instead. */
  | { code: 'mandate_offer_gone'; instruction: typeof RECEIVE_INSTRUCTION; status: number };

export type RetryConnectResult =
  | {
      ok: true;
      value: StoredMandate;
      report: DeliveryReport;
      /** Set when the first revocation list was due and publishing was tried. A failure keeps the mandate. */
      publish?: PublishOutcome;
    }
  | { ok: false; error: RetryConnectError };

export interface RetryConnectDeps extends DeliverConnectDeps {
  /** The Wallet's allowed hosts, read again on every retry. */
  hosts: () => ReadonlySet<string>;
}

export const RECEIVE_INSTRUCTION = 'ttt-pay mandate receive';

/**
 * "Try again" after the binding was delivered but the mandate was not (Requirements 6.14, 9.3, 9.4).
 * Re-runs the host and own-key checks, asks for ONE new grant (`['mandate','revocation-list']` while the
 * first list is due, else `['mandate']`), then signs and posts the mandate for the same Mandate_Offer.
 * The binding is never signed or posted here. The grant ends retired whatever happens.
 */
export async function retryConnectMandate(
  offer: ConnectOffer,
  form: PaymentMandateForm,
  deps: RetryConnectDeps,
): Promise<RetryConnectResult> {
  const { gate, ledger, store, clock } = deps;
  const fail = (error: RetryConnectError): RetryConnectResult => ({ ok: false, error });

  let hostAllowed: boolean;
  try {
    hostAllowed = deps.hosts().has(offer.relayOrigin);
  } catch {
    hostAllowed = false;
  }
  if (!hostAllowed) return fail({ code: 'host_not_allowed' });
  let ownerDid: Did | undefined;
  try {
    const owner = await store.getOwner();
    const did = owner === undefined ? undefined : jwkToDid(owner.publicJwk);
    ownerDid = did !== undefined && did.ok ? did.value : undefined;
  } catch {
    ownerDid = undefined;
  }
  if (ownerDid === undefined) return fail({ code: 'no_owner' });
  if (offer.agentDid === ownerDid) return fail({ code: 'own_key' });

  // Early checks only, with a reading from before the passkey prompt. It is not used for any date.
  const earlyNow = clock();
  const early = validateConnectForm(form, earlyNow, deps.validityDays);
  if (!early.ok) return fail({ code: 'invalid_form', fields: early.error.fields });
  if ((await findSharablePerson(store, earlyNow)) === undefined) return fail({ code: 'no_person' });

  const publishDeps = deps.publish;
  const due = publishDeps !== undefined && (await firstListDue(store));
  const steps: GrantSteps = due ? ['mandate', 'revocation-list'] : ['mandate'];
  const unlocked = await gate.request(steps);
  if (!unlocked.ok) return fail({ code: 'unlock_denied', reason: unlocked.reason });
  const grant = unlocked.grant;

  try {
    // The one reading for the mandate dates, taken after the passkey check.
    const validated = validateConnectForm(form, clock(), deps.validityDays);
    if (!validated.ok) return fail({ code: 'invalid_form', fields: validated.error.fields });
    const delivered = await signAndStoreMandate(offer, validated.value, grant, deps);
    if (!delivered.ok) {
      const e = delivered.error;
      // Only 404 (expired or unknown) and 409 (already used) mean the offer is gone.
      if (e.code === 'mandate_rejected' && (e.status === 404 || e.status === 409)) {
        return fail({ code: 'mandate_offer_gone', instruction: RECEIVE_INSTRUCTION, status: e.status });
      }
      return fail(e);
    }
    let publish: PublishOutcome | undefined;
    if (due && publishDeps !== undefined) {
      try {
        publish = await publishOnFirstMandate(publishDeps, grant);
      } catch {
        publish = undefined;
      }
    }
    return {
      ok: true,
      value: delivered.value.mandate,
      report: delivered.value.report,
      ...(publish !== undefined ? { publish } : {}),
    };
  } finally {
    ledger.release(grant);
  }
}

/**
 * One Connect_Grant, then in this order: sign the binding, post it, sign the mandate, post it, publish
 * the first revocation list when due (Requirements 8.4 to 8.6, 8.9). The binding and mandate expiries
 * come from one clock reading, so the mandate never outlives the binding (Requirements 10.7, 10.9).
 *
 * The signer retires the grant on its last step and on any failure; the `finally` here is a safety net
 * (release is idempotent), so the grant can never sign again once this function returns.
 */
export async function deliverConnect(
  offer: ConnectOffer,
  form: PaymentMandateForm,
  deps: DeliverConnectDeps,
): Promise<DeliverConnectResult> {
  const { gate, ledger, store, clock } = deps;
  const fail = (error: DeliverConnectError, bindingDelivered = false): DeliverConnectResult => ({
    ok: false,
    error,
    bindingDelivered,
  });

  // Early checks only, with a reading from before the passkey prompt. It is not used for any date.
  const earlyNow = clock();
  const early = validateConnectForm(form, earlyNow, deps.validityDays);
  if (!early.ok) return fail({ code: 'invalid_form', fields: early.error.fields });
  // `validateConnectForm` accepted only 7, 30 or 90, which `issueOwnerBinding` accepts too.
  const validityDays = deps.validityDays as ConnectDays;
  if ((await findSharablePerson(store, earlyNow)) === undefined) return fail({ code: 'no_person' });

  const publishDeps = deps.publish;
  const due = publishDeps !== undefined && (await firstListDue(store));
  const steps: GrantSteps = due ? ['binding', 'mandate', 'revocation-list'] : ['binding', 'mandate'];
  const unlocked = await gate.request(steps);
  if (!unlocked.ok) return fail({ code: 'unlock_denied', reason: unlocked.reason });
  const grant = unlocked.grant;

  try {
    // One clock reading, taken after the passkey check, drives both: binding expiry and
    // `limits.notAfter` are both `now + days`, and the grant (minted at the prompt) is valid at `now`.
    const now = clock();
    const validated = validateConnectForm(form, now, deps.validityDays);
    if (!validated.ok) return fail({ code: 'invalid_form', fields: validated.error.fields });
    const limits = validated.value;
    const issued = await issueOwnerBinding(
      { agentDid: offer.agentDid, validityDays },
      { gate, ledger, store, clock: () => now },
      grant,
    );
    if (!issued.ok) return fail({ code: 'binding_not_signed', cause: issued.error });
    const binding = issued.value;

    const sent = await postCredential(offer.relayOrigin, offer.bindingOfferId, binding.credential, deps);
    if (!sent.ok) {
      // An unreachable Relay may still have received the binding, so the stored copy stays.
      if (sent.kind !== 'unreachable') {
        try {
          await store.deleteBinding(binding.id);
        } catch {
          /* best effort */
        }
      }
      if (sent.kind === 'host_not_allowed') return fail({ code: 'host_not_allowed' });
      if (sent.kind === 'unreachable') return fail({ code: 'binding_unreachable' });
      return fail({ code: 'binding_rejected', status: sent.status ?? 0 });
    }

    const delivered = await signAndStoreMandate(offer, limits, grant, deps);
    if (!delivered.ok) return fail(delivered.error, true);

    let publish: PublishOutcome | undefined;
    if (due && publishDeps !== undefined) {
      try {
        publish = await publishOnFirstMandate(publishDeps, grant);
      } catch {
        publish = undefined;
      }
    }
    return {
      ok: true,
      binding,
      mandate: delivered.value.mandate,
      report: delivered.value.report,
      ...(publish !== undefined ? { publish } : {}),
    };
  } finally {
    ledger.release(grant);
  }
}
