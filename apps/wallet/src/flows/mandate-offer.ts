import { decodeMandatePayload } from '@trick-or-trust/guard/wire';
import { issueMandate } from '@trick-or-trust/seal';
import type { Did } from '@trick-or-trust/seal';
import { HostNotAllowedError } from '../hosts.js';
import { createOwnerSigner } from '../signer.js';
import type { StoredBinding, StoredMandate } from '../store/types.js';
import type { UnlockDenial } from '../unlock/gate.js';
import { RELAY_TIMEOUT_MS } from './bind-agent.js';
import type { SigningDeps } from './deps.js';
import { allConfirmed, isPaymentAction, validateMandateForm } from './mandate.js';
import type { Confirmations, MandateField, MandateForm, Result } from './mandate.js';
/** What a scanned or pasted mandate text asks for. */
export interface MandateOffer {
  agentDid: Did;
  relayOrigin: string;
  offerId: string;
  /** The agent's payment address, as the agent sent it. */
  payerAddress: string;
}
export type MandateOfferError = 'invalid_qr' | 'host_not_allowed' | 'agent_not_bound';
/**
 * Validates the Mandate_Text. Pure: no Relay contact and no unlock, whatever the outcome.
 * The Relay origin must be in `hosts` and the agent must be bound by this Wallet
 * (a binding that is expired at `now` does not count, when `now` is given).
 */
export function prepareMandateOffer(
  text: string,
  hosts: ReadonlySet<string>,
  bindings: readonly Pick<StoredBinding, 'agentDid' | 'expiresAt'>[],
  now?: number,
): Result<MandateOffer, MandateOfferError> {
  try {
    const decoded = decodeMandatePayload(typeof text === 'string' ? text.trim() : text);
    if (!decoded.ok) return { ok: false, error: 'invalid_qr' };
    const { did, relay, id, payer } = decoded.value;
    if (!hosts.has(relay)) return { ok: false, error: 'host_not_allowed' };
    const bound = bindings.some((b) => b.agentDid === did && (now === undefined || b.expiresAt > now));
    if (!bound) return { ok: false, error: 'agent_not_bound' };
    return { ok: true, value: { agentDid: did as Did, relayOrigin: relay, offerId: id, payerAddress: payer } };
  } catch {
    return { ok: false, error: 'invalid_qr' };
  }
}
export type DeliverMandateError =
  | { code: 'invalid_form'; fields: MandateField[] }
  | { code: 'not_confirmed' }
  | { code: 'unlock_denied'; reason: UnlockDenial | string }
  | { code: 'signing_failed'; reason?: string }
  | { code: 'not_saved' }
  | { code: 'host_not_allowed' }
  | { code: 'relay_rejected'; status: number }
  | { code: 'relay_unreachable' };
export interface DeliverMandateDeps extends SigningDeps {
  /** The host-guarded fetch from the app context. */
  fetch: typeof fetch;
  timeoutMs?: number;
}
/**
 * Signs a mandate and posts it to the Relay. No Challenge is involved: one grant with the single step
 * `mandate`. The mandate is stored before the POST and deleted again on any status other than 202 and on
 * any network failure, so a mandate the agent never received does not stay in the Wallet.
 */
export async function deliverMandate(
  offer: MandateOffer,
  form: MandateForm,
  confirmations: Confirmations,
  deps: DeliverMandateDeps,
): Promise<Result<StoredMandate, DeliverMandateError>> {
  const { gate, ledger, store, clock } = deps;
  const fail = (error: DeliverMandateError): { ok: false; error: DeliverMandateError } => ({ ok: false, error });
  const limits = validateMandateForm(form, clock());
  if (!limits.ok) return fail({ code: 'invalid_form', fields: limits.error.fields });
  // A mandate offer is for payments: any other shape is refused here.
  if (!isPaymentAction(limits.value.action)) return fail({ code: 'invalid_form', fields: ['action'] });
  // The agent is bound by this Wallet (checked in `prepareMandateOffer`), so no unbound-agent box is needed.
  if (!allConfirmed(limits.value, confirmations, false)) return fail({ code: 'not_confirmed' });
  const unlocked = await gate.request(['mandate']);
  if (!unlocked.ok) return fail({ code: 'unlock_denied', reason: unlocked.reason });
  const grant = unlocked.grant;
  try {
    let issued: { credential: string; id: string };
    try {
      const signer = await createOwnerSigner({ grant, step: 'mandate', ledger, store, clock });
      const m = await issueMandate(
        { ownerKey: signer, agentDid: offer.agentDid, limits: limits.value, expiresAt: limits.value.notAfter },
        { clock },
      );
      if (!m.ok) return fail({ code: 'signing_failed', reason: m.reason });
      issued = m.value;
    } catch {
      return fail({ code: 'signing_failed' });
    }
    const mandate: StoredMandate = {
      id: issued.id,
      agentDid: offer.agentDid,
      limits: limits.value,
      expiresAt: limits.value.notAfter,
      credential: issued.credential,
      createdAt: clock(),
    };
    try {
      await store.putMandate(mandate);
    } catch {
      return fail({ code: 'not_saved' });
    }
    const rollback = async (): Promise<void> => {
      try {
        await store.deleteMandate(mandate.id);
      } catch {
        /* best effort: the store has no other way to report this */
      }
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('timeout')), deps.timeoutMs ?? RELAY_TIMEOUT_MS);
    let status: number;
    try {
      const response = await deps.fetch(
        `${offer.relayOrigin}/v1/bindings/${encodeURIComponent(offer.offerId)}/credential`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ credential: mandate.credential }),
          signal: controller.signal,
        },
      );
      status = response.status;
    } catch (error) {
      await rollback();
      return fail(error instanceof HostNotAllowedError ? { code: 'host_not_allowed' } : { code: 'relay_unreachable' });
    } finally {
      clearTimeout(timer);
    }
    if (status !== 202) {
      await rollback();
      return fail({ code: 'relay_rejected', status });
    }
    return { ok: true, value: mandate };
  } finally {
    ledger.release(grant);
  }
}
