import { MAX_BINDING_MS, didToJwk, issueBinding } from '@trick-or-trust/seal';
import type { Did } from '@trick-or-trust/seal';
import { createOwnerSigner } from '../signer.js';
import type { StoredBinding } from '../store/types.js';
import type { UnlockDenial } from '../unlock/gate.js';
import type { Grant } from '../unlock/grant-ledger.js';
import type { SigningDeps } from './deps.js';

export const MAX_AGENT_DID_LENGTH = 2048;
const DAY_MS = 86_400_000;

export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export interface PersonSummary {
  name: string;
}

export interface BindingPreview {
  agentDid: Did;
  ownerName: string;
}

export type BindingError = 'invalid_agent' | 'own_key';

export type BindingFlowError =
  | { code: 'invalid_agent' | 'own_key' | 'invalid_validity' | 'no_owner' | 'sign_failed' | 'not_saved' }
  | { code: 'not_confirmed'; reason: UnlockDenial }
  | { code: 'seal_rejected'; reason: string };

export function prepareBinding(
  input: string,
  ownerDid: Did,
  person: PersonSummary | undefined,
): Result<BindingPreview, BindingError> {
  if (typeof input !== 'string' || input.length === 0 || input.length > MAX_AGENT_DID_LENGTH) {
    return { ok: false, error: 'invalid_agent' };
  }
  if (!didToJwk(input).ok) return { ok: false, error: 'invalid_agent' };
  if (input === ownerDid) return { ok: false, error: 'own_key' };
  return { ok: true, value: { agentDid: input as Did, ownerName: person?.name ?? 'unknown' } };
}

export async function issueOwnerBinding(
  args: { agentDid: string; validityDays: 1 | 7 | 30 | 90 },
  deps: SigningDeps,
  suppliedGrant?: Grant,
): Promise<Result<StoredBinding, BindingFlowError>> {
  const { gate, ledger, store, clock } = deps;
  const fail = (error: BindingFlowError): Result<StoredBinding, BindingFlowError> => ({ ok: false, error });

  const { agentDid, validityDays } = args;
  if (validityDays !== 1 && validityDays !== 7 && validityDays !== 30 && validityDays !== 90) return fail({ code: 'invalid_validity' });

  const owner = await store.getOwner();
  if (owner === undefined) return fail({ code: 'no_owner' });
  const prepared = prepareBinding(agentDid, owner.did, undefined);
  if (!prepared.ok) return fail({ code: prepared.error });

  const now = clock();
  const expiresAt = now + validityDays * DAY_MS;
  // Checked before any grant is requested (Requirement 16.9).
  if (expiresAt - now > MAX_BINDING_MS) return fail({ code: 'invalid_validity' });

  // A supplied Grant belongs to the caller: no request, no release (Requirements 8.7, 8.8, 8.14).
  let grant: Grant;
  if (suppliedGrant === undefined) {
    const unlocked = await gate.request(['binding']);
    if (!unlocked.ok) return fail({ code: 'not_confirmed', reason: unlocked.reason });
    grant = unlocked.grant;
  } else {
    grant = suppliedGrant;
  }

  try {
    let signer;
    try {
      signer = await createOwnerSigner({ grant, step: 'binding', ledger, store, clock });
    } catch {
      return fail({ code: 'sign_failed' });
    }
    const issued = await issueBinding({ ownerKey: signer, agentDid, expiresAt }, { clock });
    if (!issued.ok) return fail({ code: 'seal_rejected', reason: issued.reason });

    const binding: StoredBinding = {
      id: issued.value.id,
      agentDid: agentDid as Did,
      expiresAt,
      credential: issued.value.credential,
      createdAt: now,
    };
    try {
      await store.putBinding(binding);
    } catch {
      return fail({ code: 'not_saved' });
    }
    return { ok: true, value: binding };
  } finally {
    if (suppliedGrant === undefined) ledger.release(grant);
  }
}
