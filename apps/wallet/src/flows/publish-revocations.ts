/**
 * Signs the Owner's revocation list and publishes it to the Registry
 * (gatekeeper Requirements 13.1, 13.2, 13.7, 13.8, 13.9).
 *
 * The local list is never changed here. A failure at any step leaves every revoked id in
 * the local list and is reported as a state the screens can show ("revoked here, not
 * published yet") and the next open or an explicit Owner action can retry.
 */
import { jwkToDid, signRevocationList, verifyRevocationList } from '@trick-or-trust/seal';
import type { Did } from '@trick-or-trust/seal';
import type { WalletConfig } from '../config.js';
import { createOwnerSigner } from '../signer.js';
import type { KeyStore } from '../store/types.js';
import type { UnlockDenial, UnlockGate } from '../unlock/gate.js';
import type { Grant, GrantLedger } from '../unlock/grant-ledger.js';
import { loadRevocationState } from './revocation.js';

export const REVOCATIONS_PATH = '/v1/revocations';

export interface PublishDeps {
  config: Pick<WalletConfig, 'registryOrigin'>;
  /** The host-guarded fetch of the Wallet. */
  fetch: typeof fetch;
  /** The Wallet's allowed hosts. The Registry origin must be one of them. */
  hosts: () => ReadonlySet<string>;
  gate: Pick<UnlockGate, 'request'>;
  ledger: GrantLedger;
  store: KeyStore;
  clock: () => number;
}

export type PublishStage = 'load' | 'unlock' | 'sign' | 'persist' | 'send';

export type PublishFailureCode =
  | 'damaged'
  | 'no_owner'
  | 'not_approved'
  | 'sign_failed'
  | 'version_overflow'
  | 'store_failed'
  | 'no_signed_list'
  | 'host_not_allowed'
  | 'network'
  | 'timeout'
  | 'conflict'
  | 'rejected';

/**
 * `published`: the Registry accepted the list. `not_published`: the revocation is in the local
 * list, the Registry does not have it yet, and a retry is due (Requirement 13.7).
 */
export type PublishOutcome =
  | { ok: true; status: 'published'; version: number }
  | {
      ok: false;
      status: 'not_published';
      stage: PublishStage;
      code: PublishFailureCode;
      /** Set when a version was signed and stored, so a retry can re-send it without a signature. */
      version?: number;
      denial?: UnlockDenial;
    };

type Failure = Extract<PublishOutcome, { ok: false }>;

const fail = (
  stage: PublishStage,
  code: PublishFailureCode,
  extra: { version?: number; denial?: UnlockDenial } = {},
): Failure => ({ ok: false, status: 'not_published', stage, code, ...extra });

/** One publish at a time per store, so two calls never pick the same version. */
const queues = new WeakMap<object, Promise<unknown>>();

function serialized<T>(key: object, job: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.then(job, job);
  queues.set(
    key,
    next.catch(() => undefined),
  );
  return next;
}

/** The Registry URL for the list, or undefined when its origin is not an allowed host. */
export function registryUrl(deps: PublishDeps): string | undefined {
  const origin = deps.config.registryOrigin;
  let hosts: ReadonlySet<string>;
  try {
    hosts = deps.hosts();
  } catch {
    return undefined;
  }
  if (!hosts.has(origin)) return undefined;
  return `${origin}${REVOCATIONS_PATH}`;
}

/** Sends a signed list. The only request this module makes, and only to the Registry host. Never throws. */
async function putSignedList(
  deps: PublishDeps,
  jws: string,
  version: number,
): Promise<PublishOutcome> {
  const url = registryUrl(deps);
  if (url === undefined) return fail('send', 'host_not_allowed', { version });
  try {
    const res = await deps.fetch(url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jws }),
      redirect: 'error',
    });
    if (res.status === 204 || res.status === 200) return { ok: true, status: 'published', version };
    if (res.status === 409) return fail('send', 'conflict', { version });
    return fail('send', 'rejected', { version });
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'HostNotAllowedError') return fail('send', 'host_not_allowed', { version });
    if (name === 'AbortError' || name === 'TimeoutError') return fail('send', 'timeout', { version });
    return fail('send', 'network', { version });
  }
}

/** The highest version this Wallet signed: the persisted counter, or the version inside the stored list. */
async function highestSignedVersion(store: KeyStore, owner: Did): Promise<number> {
  const counter = (await store.getPublishedVersion()) ?? 0;
  const text = await store.getSignedList();
  if (text === undefined) return counter;
  const verified = await verifyRevocationList({ jws: text, expectedOwner: owner });
  return verified.ok ? Math.max(counter, verified.value.version) : counter;
}

/**
 * Only binding and mandate ids go into the signed list, plus the ids of the list signed before
 * (which were filtered the same way), so a published revocation is never dropped.
 */
async function listableIds(store: KeyStore, owner: Did, ids: readonly string[]): Promise<string[]> {
  const allowed = new Set<string>();
  for (const b of await store.listBindings()) allowed.add(b.id);
  for (const m of await store.listMandates()) allowed.add(m.id);
  const text = await store.getSignedList();
  if (text !== undefined) {
    const prior = await verifyRevocationList({ jws: text, expectedOwner: owner });
    if (prior.ok) for (const id of prior.value.list.ids) allowed.add(id);
  }
  return ids.filter((id) => allowed.has(id));
}

export interface SignOptions {
  /**
   * An unspent ['revoke', 'revocation-list'] grant from the Passkey check the Owner just passed
   * (`revokeCredential` with `withListGrant`). When given, no new check is requested, and the
   * grant is always spent or released here.
   */
  grant?: Grant;
}

/**
 * Signs the current local list with one passkey check (grant `revoke` then `revocation-list`),
 * persists the new version, stores the signed text and publishes it. Never throws.
 */
export function signAndPublish(deps: PublishDeps, options: SignOptions = {}): Promise<PublishOutcome> {
  return serialized(deps.store, async () => {
    const outcome = await signAndPublishNow(deps, options.grant);
    // A grant handed in is never left behind, whatever the outcome (no-op once spent).
    if (options.grant !== undefined) deps.ledger.release(options.grant);
    return outcome;
  });
}

async function signAndPublishNow(deps: PublishDeps, given: Grant | undefined): Promise<PublishOutcome> {
  const { store, gate, ledger, clock } = deps;
  let ownerDid: Did;
  let ids: string[];
  let version: number;
  try {
    const state = await loadRevocationState(store);
    if (state.state === 'damaged') return fail('load', 'damaged');
    const owner = await store.getOwner();
    if (owner === undefined) return fail('load', 'no_owner');
    const did = jwkToDid(owner.publicJwk);
    if (!did.ok) return fail('load', 'no_owner');
    ownerDid = did.value;
    ids = await listableIds(store, ownerDid, state.list.ids);
    version = (await highestSignedVersion(store, ownerDid)) + 1;
    if (!Number.isSafeInteger(version)) return fail('load', 'version_overflow');
  } catch {
    return fail('load', 'store_failed');
  }

  let grant: Grant;
  if (given !== undefined) {
    grant = given;
  } else {
    const unlocked = await gate.request(['revoke', 'revocation-list']);
    if (!unlocked.ok) return fail('unlock', 'not_approved', { denial: unlocked.reason });
    grant = unlocked.grant;
  }

  let jws: string;
  try {
    // The `revoke` step is spent here; the `revocation-list` step is spent by the Signer.
    // A ['mandate', 'revocation-list'] grant has its first step spent already by the mandate signer.
    if (grant.steps[0] === 'revoke' && !ledger.take(grant, 'revoke', clock()).ok) return fail('sign', 'sign_failed');
    const signer = await createOwnerSigner({ grant, step: 'revocation-list', ledger, store, clock });
    const signed = await signRevocationList({ ownerKey: signer, ownerDid, ids, version }, { clock });
    if (!signed.ok) return fail('sign', 'sign_failed');
    jws = signed.value.jws;
  } catch {
    return fail('sign', 'sign_failed');
  } finally {
    ledger.release(grant);
  }

  // The version is persisted before the PUT, so a crash after this point never reuses it.
  try {
    await store.setPublishedVersion(version);
    await store.setSignedList(jws);
  } catch {
    return fail('persist', 'store_failed');
  }
  return putSignedList(deps, jws, version);
}

/**
 * Sends the stored signed list again, with no new signature and no passkey check
 * (Requirement 13.4). Used for a retry when a signed list is already stored.
 */
export function republishStored(deps: PublishDeps): Promise<PublishOutcome> {
  return serialized(deps.store, async () => {
    let jws: string | undefined;
    let version: number;
    try {
      jws = await deps.store.getSignedList();
      if (jws === undefined) return fail('load', 'no_signed_list');
      const owner = await deps.store.getOwner();
      const did = owner === undefined ? undefined : jwkToDid(owner.publicJwk);
      if (did === undefined || !did.ok) return fail('load', 'no_owner');
      const verified = await verifyRevocationList({ jws, expectedOwner: did.value });
      if (!verified.ok) return fail('load', 'no_signed_list');
      version = verified.value.version;
    } catch {
      return fail('load', 'store_failed');
    }
    return putSignedList(deps, jws, version);
  });
}
