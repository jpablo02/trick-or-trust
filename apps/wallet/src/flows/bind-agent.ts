import { decodeBindPayload } from '@trick-or-trust/guard/wire';
import type { Did } from '@trick-or-trust/seal';
import { HostNotAllowedError } from '../hosts.js';
import type { StoredBinding } from '../store/types.js';
import { issueOwnerBinding } from './binding.js';
import type { BindingFlowError, Result } from './binding.js';
import type { SigningDeps } from './deps.js';

/** The Binding_Credential lifetime the Owner confirms (Requirement 18.5). */
export const BIND_AGENT_VALIDITY_DAYS = 30;
export const RELAY_TIMEOUT_MS = 10_000;

export interface BindOffer {
  agentDid: Did;
  relayOrigin: string;
  offerId: string;
  ownerDid: Did;
  validityDays: typeof BIND_AGENT_VALIDITY_DAYS;
}

export type BindOfferError = 'invalid_qr' | 'host_not_allowed' | 'no_owner' | 'own_key';

export type DeliverBindingError =
  | { code: 'host_not_allowed' }
  | { code: 'not_signed'; cause: BindingFlowError }
  | { code: 'relay_rejected'; status: number }
  | { code: 'relay_unreachable' };

export interface DeliverBindingDeps extends SigningDeps {
  /** The host-guarded fetch from the app context. */
  fetch: typeof fetch;
  /** Called only after the Relay answered 202. */
  recordDelivered?: (binding: StoredBinding) => void | Promise<void>;
  timeoutMs?: number;
}

/**
 * Validates the scanned or pasted QR payload. Pure: no Relay contact and no unlock,
 * whatever the outcome (Requirements 18.1 to 18.4, 18.10).
 */
export function prepareBindOffer(
  payload: string,
  hosts: ReadonlySet<string>,
  ownerDid: Did | undefined,
): Result<BindOffer, BindOfferError> {
  const decoded = decodeBindPayload(payload);
  if (!decoded.ok) return { ok: false, error: 'invalid_qr' };
  const { did, relay, id } = decoded.value;
  if (!hosts.has(relay)) return { ok: false, error: 'host_not_allowed' };
  if (ownerDid === undefined) return { ok: false, error: 'no_owner' };
  if (did === ownerDid) return { ok: false, error: 'own_key' };
  return {
    ok: true,
    value: {
      agentDid: did as Did,
      relayOrigin: relay,
      offerId: id,
      ownerDid,
      validityDays: BIND_AGENT_VALIDITY_DAYS,
    },
  };
}

/**
 * Signs the binding (passkey unlock inside `issueOwnerBinding`) and posts it to the Relay.
 * Delivery is recorded only when the Relay answers 202 (Requirements 18.6 to 18.9).
 */
export async function deliverBinding(
  offer: BindOffer,
  deps: DeliverBindingDeps,
): Promise<Result<StoredBinding, DeliverBindingError>> {
  const issued = await issueOwnerBinding(
    { agentDid: offer.agentDid, validityDays: offer.validityDays },
    deps,
  );
  if (!issued.ok) return { ok: false, error: { code: 'not_signed', cause: issued.error } };
  const binding = issued.value;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), deps.timeoutMs ?? RELAY_TIMEOUT_MS);
  let status: number;
  try {
    const response = await deps.fetch(
      `${offer.relayOrigin}/v1/bindings/${encodeURIComponent(offer.offerId)}/credential`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ credential: binding.credential }),
        signal: controller.signal,
      },
    );
    status = response.status;
  } catch (error) {
    if (error instanceof HostNotAllowedError) return { ok: false, error: { code: 'host_not_allowed' } };
    return { ok: false, error: { code: 'relay_unreachable' } };
  } finally {
    clearTimeout(timer);
  }

  if (status !== 202) return { ok: false, error: { code: 'relay_rejected', status } };
  await deps.recordDelivered?.(binding);
  return { ok: true, value: binding };
}
