/**
 * When the Wallet publishes the revocation list (gatekeeper Requirements 13.3 to 13.6, 13.10).
 *
 * - after every revocation: sign and publish (`publishAfterRevocation`);
 * - on open: compare with the host and re-send the stored signed text when the host is behind,
 *   with no new signature and no passkey check (`syncOnOpen`);
 * - on the first mandate delivery: sign and publish the current list when none was ever
 *   published (`publishOnFirstMandate`).
 *
 * A reset of a damaged list never publishes: `resetRevocationList` does not call this module.
 * The older unsigned list text is parsed by `loadRevocationState` inside `signAndPublish`,
 * so signing it at the next signature loses no id.
 */
import { jwkToDid, verifyRevocationList } from '@trick-or-trust/seal';
import type { KeyStore } from '../store/types.js';
import type { Grant } from '../unlock/grant-ledger.js';
import type { PublishDeps, PublishOutcome } from './publish-revocations.js';
import { registryUrl, republishStored, signAndPublish } from './publish-revocations.js';
import type { RevocationFlowResult } from './revocation.js';
import { revokeCredential } from './revocation.js';

export type SyncOutcome =
  | { status: 'nothing_stored' }
  | { status: 'current'; hostVersion: number }
  | { status: 'unreachable' }
  | { status: 'republished'; outcome: PublishOutcome };

/** Requirement 13.3. */
export function publishAfterRevocation(deps: PublishDeps): Promise<PublishOutcome> {
  return signAndPublish(deps);
}

export interface RevokeAndPublishResult {
  /** The local revocation, as `revokeCredential` reports it (never carries the grant). */
  result: RevocationFlowResult;
  /** Set when the local revocation succeeded and publishing was tried. */
  publish?: PublishOutcome;
}

/**
 * Revokes locally, then signs and publishes the list, with exactly one Passkey check: one gate
 * request for ['revoke', 'revocation-list'] covers the whole flow (Requirement 13.3). A failed
 * sign or publish keeps the id in the local list; the next open or an Owner retry sends it.
 */
export async function revokeAndPublish(
  args: Parameters<typeof revokeCredential>[0],
  deps: PublishDeps,
): Promise<RevokeAndPublishResult> {
  const revoked = await revokeCredential(
    args,
    { gate: deps.gate, store: deps.store, ledger: deps.ledger },
    { withListGrant: true },
  );
  if (!revoked.ok) return { result: revoked };
  const { grant, ...result } = revoked;
  // Not reached: withListGrant always returns the grant. Never ask for a second check.
  if (grant === undefined) return { result };
  return { result, publish: await signAndPublish(deps, { grant }) };
}

/** The version the host holds for this owner: a number, `none` (no list) or `unknown` (no usable answer). */
async function hostVersion(
  deps: PublishDeps,
  owner: Parameters<typeof verifyRevocationList>[0]['expectedOwner'],
): Promise<number | 'none' | 'unknown'> {
  const base = registryUrl(deps);
  if (base === undefined) return 'unknown';
  try {
    const res = await deps.fetch(`${base}?did=${encodeURIComponent(owner)}`, {
      method: 'GET',
      redirect: 'error',
    });
    if (res.status === 404) return 'none';
    if (res.status !== 200) return 'unknown';
    const body: unknown = await res.json();
    const jws =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>)['jws'] : undefined;
    if (typeof jws !== 'string') return 'none';
    const verified = await verifyRevocationList({ jws, expectedOwner: owner });
    // A list the host holds that does not verify counts as no list: the stored one replaces it.
    return verified.ok ? verified.value.version : 'none';
  } catch {
    return 'unknown';
  }
}

/** Requirement 13.4. Never throws. */
export async function syncOnOpen(deps: PublishDeps): Promise<SyncOutcome> {
  try {
    const stored = await deps.store.getSignedList();
    if (stored === undefined) return { status: 'nothing_stored' };
    const owner = await deps.store.getOwner();
    const did = owner === undefined ? undefined : jwkToDid(owner.publicJwk);
    if (did === undefined || !did.ok) return { status: 'nothing_stored' };
    const local = await verifyRevocationList({ jws: stored, expectedOwner: did.value });
    if (!local.ok) return { status: 'nothing_stored' };

    const host = await hostVersion(deps, did.value);
    if (host === 'unknown') return { status: 'unreachable' };
    if (host !== 'none' && host >= local.value.version) return { status: 'current', hostVersion: host };
    return { status: 'republished', outcome: await republishStored(deps) };
  } catch {
    return { status: 'unreachable' };
  }
}

/**
 * Requirement 13.5. Signs and publishes only when no list was ever signed or published.
 * Returns `undefined` when nothing was due.
 */
export async function publishOnFirstMandate(
  deps: PublishDeps,
  grant?: Grant,
): Promise<PublishOutcome | undefined> {
  if (!(await firstListDue(deps.store))) {
    // A grant handed in is never left behind.
    if (grant !== undefined) deps.ledger.release(grant);
    return undefined;
  }
  return grant === undefined ? signAndPublish(deps) : signAndPublish(deps, { grant });
}

/** True when no list was ever signed or published. False on a read error (fail closed: sign nothing). */
export async function firstListDue(store: Pick<KeyStore, 'getPublishedVersion' | 'getSignedList'>): Promise<boolean> {
  try {
    const [version, signed] = await Promise.all([store.getPublishedVersion(), store.getSignedList()]);
    return version === undefined && signed === undefined;
  } catch {
    return false;
  }
}

/**
 * The explicit Owner retry (Requirement 13.7). `stored` re-sends the stored signed list with no
 * new signature; if none is stored, or `sign` is asked, it signs and publishes the current list.
 */
export async function retryPublish(deps: PublishDeps, mode: 'stored' | 'sign'): Promise<PublishOutcome> {
  if (mode === 'stored') {
    const outcome = await republishStored(deps);
    if (outcome.ok || outcome.code !== 'no_signed_list') return outcome;
  }
  return signAndPublish(deps);
}

/** The pieces of the app services the publish flow needs. */
export interface PublishServices {
  store: PublishDeps['store'];
  ledger: PublishDeps['ledger'];
  gate: PublishDeps['gate'];
  clock: PublishDeps['clock'];
  fetch: PublishDeps['fetch'];
  config: { ok: true; value: PublishDeps['config'] } | { ok: false };
  /** The Owner's allowed hosts. Without it nothing is published (fail closed). */
  hostList?: (() => ReadonlySet<string>) | undefined;
}

/** `undefined` when the Wallet has no valid config, so nothing is published. */
export function publishDepsFrom(s: PublishServices): PublishDeps | undefined {
  if (!s.config.ok || s.hostList === undefined) return undefined;
  return {
    config: { registryOrigin: s.config.value.registryOrigin },
    fetch: s.fetch,
    hosts: s.hostList,
    gate: s.gate,
    ledger: s.ledger,
    store: s.store,
    clock: s.clock,
  };
}
