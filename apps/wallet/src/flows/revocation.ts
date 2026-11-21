import {
  emptyRevocationList,
  isRevoked,
  parseRevocationList,
  revoke,
  serializeRevocationList,
} from '@trick-or-trust/seal';
import type { Did, FailureReason, RevocationList } from '@trick-or-trust/seal';
import type { KeyStore } from '../store/types.js';
import type { UnlockDenial, UnlockGate } from '../unlock/gate.js';
import type { GrantLedger } from '../unlock/grant-ledger.js';

/**
 * Revocation changes only the Owner's local list. It asks the gate for a Passkey check
 * (grant ['revoke'], no Signer, no key), produces the list with the Seal and stores it.
 * The list is sent to no host (Requirements 13.6, 13.7).
 */

export type CredentialStatus = 'active' | 'expired' | 'revoked';

export type RevocationState =
  | { state: 'ready'; list: RevocationList; text: string }
  | { state: 'damaged' };

export type RevocationFlowError =
  | { code: 'damaged' }
  | { code: 'invalid_input'; reason: FailureReason }
  | { code: 'not_approved'; reason: UnlockDenial }
  | { code: 'store_failed' };

export type RevocationFlowResult =
  | { ok: true; list: RevocationList; text: string }
  | { ok: false; error: RevocationFlowError };

export interface RevocationDeps {
  gate: Pick<UnlockGate, 'request'>;
  store: Pick<KeyStore, 'getRevocationListText' | 'setRevocationListText' | 'listMandates'>;
  /** When given, the ['revoke'] grant is released as soon as the check is done. */
  ledger?: Pick<GrantLedger, 'release'>;
}

/** Wraps the Seal `revoke`. Adds no logic. */
export function revokeId(
  list: RevocationList,
  id: string,
): { ok: true; value: RevocationList } | { ok: false; reason: FailureReason } {
  return revoke(list, id);
}

/** Derived, never stored (Requirement 13.1). */
export function credentialStatus(
  list: RevocationList,
  credential: { id: string; expiresAt: number },
  now: number,
): CredentialStatus {
  if (isRevoked(list, credential.id)) return 'revoked';
  if (credential.expiresAt <= now) return 'expired';
  return 'active';
}

/** Loads the list. Missing text is an empty list; text that does not parse is `damaged` and is left untouched. */
export async function loadRevocationState(
  store: Pick<KeyStore, 'getRevocationListText'>,
): Promise<RevocationState> {
  const text = await store.getRevocationListText();
  if (text === undefined) {
    const list = emptyRevocationList();
    return { state: 'ready', list, text: serializeRevocationList(list) };
  }
  const parsed = parseRevocationList(text);
  if (!parsed.ok) return { state: 'damaged' };
  return { state: 'ready', list: parsed.value, text };
}

/** Ids of the stored mandates issued for `agentDid`, for the offer in Requirement 13.8. */
export async function mandateIdsFor(
  store: Pick<KeyStore, 'listMandates'>,
  agentDid: Did,
): Promise<string[]> {
  return (await store.listMandates()).filter((m) => m.agentDid === agentDid).map((m) => m.id);
}

/**
 * Replaces a damaged list with an empty one. Does nothing unless the Owner confirmed (Requirement 13.13).
 */
export async function resetRevocationList(
  store: Pick<KeyStore, 'setRevocationListText'>,
  confirmed: boolean,
): Promise<boolean> {
  if (!confirmed) return false;
  try {
    await store.setRevocationListText(serializeRevocationList(emptyRevocationList()));
    return true;
  } catch {
    return false;
  }
}

/**
 * Revokes `id`. `alsoMandatesFor` is passed only after the Owner accepted the offer to
 * revoke the mandates of that Agent_Did too (Requirement 13.8). The caller calls this only
 * after the Owner confirmed the dialog, so a dismissed dialog never reaches the gate.
 */
export async function revokeCredential(
  args: { id: string; alsoMandatesFor?: Did },
  deps: RevocationDeps,
): Promise<RevocationFlowResult> {
  try {
    const current = await loadRevocationState(deps.store);
    if (current.state === 'damaged') return { ok: false, error: { code: 'damaged' } };

    const ids = [args.id];
    if (args.alsoMandatesFor !== undefined) {
      ids.push(...(await mandateIdsFor(deps.store, args.alsoMandatesFor)));
    }

    // Validate every id before asking for a Passkey check.
    let next = current.list;
    for (const id of ids) {
      const r = revokeId(next, id);
      if (!r.ok) return { ok: false, error: { code: 'invalid_input', reason: r.reason } };
      next = r.value;
    }

    const unlock = await deps.gate.request(['revoke']);
    if (!unlock.ok) return { ok: false, error: { code: 'not_approved', reason: unlock.reason } };
    deps.ledger?.release(unlock.grant);

    const text = serializeRevocationList(next);
    await deps.store.setRevocationListText(text);
    return { ok: true, list: next, text };
  } catch {
    return { ok: false, error: { code: 'store_failed' } };
  }
}
