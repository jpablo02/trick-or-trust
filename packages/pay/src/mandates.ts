// Verification of stored mandates at decision time (Requirements 8.6, 8.7, 8.12, 9.5, 16.1, 16.2).
// Every stored credential is verified again with the Seal's `verifyMandate` against the current clock and the
// current local revocation list, then linked to the agent's binding and to the Payer_Address. A mandate that
// fails any check is dropped. Nothing is cached.
import {
  didToJwk,
  emptyRevocationList,
  isPaymentLimits,
  jwkToDid,
  PAYMENT_ACTION,
  parseRevocationList,
  verifyMandate,
  type Did,
  type FailureReason,
  type PublicJwk,
  type RevocationList,
} from '@trick-or-trust/seal';
import { MAX_REVOCATION_FILE_BYTES, resolveStoreDir } from '@trick-or-trust/guard';
import type { PayFs } from './deps.js';
import { readMandateStore } from './mandate-store.js';
import type { VerifiedMandate } from './select.js';

/** The name of the failed check, for the receive and import commands and the log. Fixed words only. */
export type MandateCheck =
  | 'format'
  | 'signature'
  | 'expiry'
  | 'revocation_list'
  | 'revoked'
  | 'action'
  | 'issuer'
  | 'subject'
  | 'key'
  | 'payer'
  | 'verification';

/** What the checks need from the loaded binding (a subset of the Guard's `LoadedBinding`). */
export interface MandateBinding {
  readonly agentDid: Did;
  /** The Owner_Key: the issuer of the agent's binding. */
  readonly ownerKey: PublicJwk;
}

export interface CheckMandateInput {
  readonly credential: string;
  readonly revocations: RevocationList;
  /** Epoch milliseconds from the injected clock. */
  readonly now: number;
  readonly binding: MandateBinding;
  /** The Payer_Address of the Pay_Key. */
  readonly payerAddress: string;
  /**
   * Keeps a mandate that is valid and linked to the binding but names another payer address. Decision time sets it:
   * `decidePayment` then denies with `payer_mismatch` (Requirement 9.6). The receive commands leave it unset, so a
   * mandate for another address is refused when it is stored.
   */
  readonly keepPayerMismatch?: boolean;
}

export type CheckedMandate =
  | { readonly ok: true; readonly mandate: VerifiedMandate }
  | { readonly ok: false; readonly check: MandateCheck };

const FAILED_BY_SEAL: Partial<Record<FailureReason, MandateCheck>> = {
  invalid_input: 'format',
  invalid_signature: 'signature',
  expired: 'expiry',
  revocation_unavailable: 'revocation_list',
  revoked: 'revoked',
};

const failed = (check: MandateCheck): CheckedMandate => ({ ok: false, check });

function sameKey(a: PublicJwk, b: PublicJwk): boolean {
  return a.kty === b.kty && a.crv === b.crv && a.x === b.x && a.y === b.y;
}

function sameDidKey(did: unknown, key: PublicJwk): boolean {
  const parsed = didToJwk(did);
  return parsed.ok && sameKey(parsed.value, key);
}

/**
 * Seal `verifyMandate` (signature, expiry, `notAfter`, revocation list), then in this order: the action is the
 * payment action, the issuer is the owner of the agent's binding, the subject is the agent, the `cnf` key is the
 * agent's key, the `payerAddress` is the Payer_Address (letter case ignored). Never throws.
 */
export async function checkMandate(input: CheckMandateInput): Promise<CheckedMandate> {
  try {
    const verified = await verifyMandate(
      { credential: input.credential, revocations: input.revocations },
      { clock: () => input.now },
    );
    if (!verified.ok) return failed(FAILED_BY_SEAL[verified.reason] ?? 'verification');
    const claims = verified.value;
    const limits = claims.limits;
    if (limits.action !== PAYMENT_ACTION || !isPaymentLimits(limits)) return failed('action');
    if (!sameDidKey(claims.iss, input.binding.ownerKey)) return failed('issuer');
    if (claims.sub !== input.binding.agentDid) return failed('subject');
    const agent = didToJwk(input.binding.agentDid);
    if (!agent.ok || !sameKey(claims.cnf.jwk, agent.value)) return failed('key');
    const ownDid = jwkToDid(claims.cnf.jwk);
    if (!ownDid.ok || ownDid.value !== input.binding.agentDid) return failed('key');
    if (input.keepPayerMismatch !== true && limits.payerAddress.toLowerCase() !== input.payerAddress.toLowerCase()) return failed('payer');
    return { ok: true, mandate: { id: claims.id, iat: claims.iat, exp: claims.exp, limits } };
  } catch {
    return failed('verification');
  }
}

export interface VerifyStoredInput {
  readonly credentials: readonly string[];
  readonly revocations: RevocationList;
  readonly now: number;
  readonly binding: MandateBinding;
  readonly payerAddress: string;
}

export interface VerifiedSet {
  readonly verified: VerifiedMandate[];
  /** The failed check of each dropped mandate, in store order. Never the credential. */
  readonly dropped: MandateCheck[];
}

/**
 * Checks every stored credential; a failing one is dropped. A mandate whose only fault is another payerAddress is
 * kept: the decision denies it with payer_mismatch instead of asking the Owner (Requirement 9.6).
 */
export async function verifyStoredMandates(input: VerifyStoredInput): Promise<VerifiedSet> {
  const verified: VerifiedMandate[] = [];
  const dropped: MandateCheck[] = [];
  for (const credential of input.credentials) {
    const checked = await checkMandate({
      credential,
      revocations: input.revocations,
      now: input.now,
      binding: input.binding,
      payerAddress: input.payerAddress,
      keepPayerMismatch: true,
    });
    if (checked.ok) verified.push(checked.mandate);
    else dropped.push(checked.check);
  }
  return { verified, dropped };
}

export type RevocationRead =
  | { readonly ok: true; readonly value: RevocationList }
  | { readonly ok: false; readonly code: 'revocation_unreadable' };

/**
 * Reads the local revocation list in `TTT_GUARD_REVOCATIONS` (checked on every decision). No path means no
 * revocations. A path that cannot be read or parsed fails closed.
 */
export async function loadRevocationList(
  fs: PayFs,
  path: string | undefined,
  /** The verified list of the Revocation_Cache (gatekeeper Requirement 15.5). Its ids are added to the file's. */
  verified?: RevocationList | undefined,
): Promise<RevocationRead> {
  let fileList = emptyRevocationList();
  if (path !== undefined && path.length > 0) {
    try {
      const parsed = parseRevocationList(await fs.readFile(path, MAX_REVOCATION_FILE_BYTES));
      if (!parsed.ok) return { ok: false, code: 'revocation_unreadable' };
      fileList = parsed.value;
    } catch {
      return { ok: false, code: 'revocation_unreadable' };
    }
  }
  if (verified === undefined || verified.ids.length === 0) return { ok: true, value: fileList };
  const union = parseRevocationList(JSON.stringify({ v: 1, ids: [...fileList.ids, ...verified.ids] }));
  return union.ok ? { ok: true, value: union.value } : { ok: false, code: 'revocation_unreadable' };
}

export interface LoadVerifiedInput {
  readonly fs: PayFs;
  /** `TTT_AGENT_STORE` after the config merge. */
  readonly agentStore: string | undefined;
  /** `TTT_GUARD_REVOCATIONS` after the config merge. */
  readonly revocationsPath: string | undefined;
  /** The verified list of the Revocation_Cache, when there is one. Added to the Guard file's ids. */
  readonly verifiedList?: RevocationList | undefined;
  readonly now: number;
  readonly binding: MandateBinding;
  readonly payerAddress: string;
}

export type LoadVerifiedResult =
  | ({ readonly ok: true } & VerifiedSet)
  | { readonly ok: false; readonly code: 'revocation_unreadable' | 'mandate_store_unreadable' };

/**
 * The edge step of a payment decision: revocation list, then Mandate_Store, then the checks. A list or a store
 * that cannot be trusted is a failure (the payment is denied), never an empty set (which would ask the Owner).
 */
export async function loadVerifiedMandates(input: LoadVerifiedInput): Promise<LoadVerifiedResult> {
  const revocations = await loadRevocationList(input.fs, input.revocationsPath, input.verifiedList);
  if (!revocations.ok) return revocations;
  const store = await readMandateStore(input.fs, resolveStoreDir(input.fs, input.agentStore));
  if (!store.ok) return store;
  const set = await verifyStoredMandates({
    credentials: store.credentials,
    revocations: revocations.value,
    now: input.now,
    binding: input.binding,
    payerAddress: input.payerAddress,
  });
  return { ok: true, ...set };
}
