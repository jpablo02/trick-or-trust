// Edge steps of a payment at a Gatekeeper shop (gatekeeper spec, Requirement 17.3, 17.4; design, "The paid request, end
// to end"). They run before the decision, so a missing proof stops the call before the Owner is asked or anything is
// recorded. Every failure is a fixed code. Nothing here logs, and no credential or key leaves these functions except the
// mandate credential text, which only goes to `buildChain`.
import type { LoadedBinding } from '@trick-or-trust/guard';
import { jwkToDid, type RevocationList } from '@trick-or-trust/seal';
import type { PayConfig } from '../config.js';
import { checkPerson } from '../delivery.js';
import type { PayDeps } from '../deps.js';
import type { PayErrorCode } from '../errors.js';
import { readMandateStore } from '../mandate-store.js';
import { checkMandate, loadRevocationList } from '../mandates.js';
import { readPersonStore } from '../person-store.js';
import { readVerifiedCache, syncRevocations } from '../revocations.js';

export type Prepared =
  | { readonly ok: true; readonly verifiedList: RevocationList; readonly union: RevocationList }
  | { readonly ok: false; readonly code: PayErrorCode };

/**
 * The verified revocation list of the Owner (refreshed from the Revocation_Host when `TTT_REVOCATIONS_URL` is set, else the
 * Revocation_Cache alone) and its union with the Guard file. No verified list is `revocation_unavailable`. Never throws.
 */
export async function prepareRevocations(input: {
  readonly deps: Pick<PayDeps, 'clock' | 'net' | 'fs'>;
  readonly config: PayConfig;
  readonly storeDir: string;
  readonly binding: LoadedBinding;
}): Promise<Prepared> {
  try {
    const { deps, config, storeDir } = input;
    const ownerDid = jwkToDid(input.binding.ownerKey);
    if (!ownerDid.ok) return { ok: false, code: 'revocation_unavailable' };
    const edge = { fs: deps.fs, net: deps.net, clock: deps.clock };
    if (config.revocationsUrl !== undefined) {
      await syncRevocations(edge, {
        baseUrl: config.revocationsUrl,
        storeDir,
        revocationsPath: config.base.revocationsPath,
        ownerDid: ownerDid.value,
      });
    }
    const signed = await readVerifiedCache(edge, storeDir, ownerDid.value);
    if (signed === undefined) return { ok: false, code: 'revocation_unavailable' };
    const union = await loadRevocationList(deps.fs, config.base.revocationsPath, signed.list);
    if (!union.ok) return { ok: false, code: 'revocation_unreadable' };
    return { ok: true, verifiedList: signed.list, union: union.value };
  } catch {
    return { ok: false, code: 'revocation_unavailable' };
  }
}

/** Checks the stored person presentation before the decision. `undefined` means it passed. Never throws. */
export async function checkStoredPerson(input: {
  readonly fs: PayDeps['fs'];
  readonly storeDir: string;
  readonly registryDid: string | undefined;
  readonly revocations: RevocationList;
  readonly now: number;
  readonly binding: LoadedBinding;
}): Promise<PayErrorCode | undefined> {
  try {
    const stored = await readPersonStore(input.fs, input.storeDir);
    if (!stored.ok) return stored.code === 'person_missing' ? 'person_missing' : 'person_invalid';
    const person = await checkPerson({
      presentation: stored.presentation,
      registryDid: input.registryDid,
      revocations: input.revocations,
      now: input.now,
      ownerKey: input.binding.ownerKey,
    });
    if (person.ok) return undefined;
    if (person.check === 'expiry') return 'person_expired';
    if (person.check === 'revocation_list') return 'revocation_unavailable';
    return 'person_invalid';
  } catch {
    return 'person_invalid';
  }
}

/** The stored credential of the verified mandate `mandateId`, found by verifying the store again. `undefined` if none. */
export async function findMandateCredential(input: {
  readonly fs: PayDeps['fs'];
  readonly storeDir: string;
  readonly mandateId: string;
  readonly revocations: RevocationList;
  readonly now: number;
  readonly binding: LoadedBinding;
  readonly payerAddress: string;
}): Promise<string | undefined> {
  try {
    const store = await readMandateStore(input.fs, input.storeDir);
    if (!store.ok) return undefined;
    for (const credential of store.credentials) {
      const checked = await checkMandate({
        credential,
        revocations: input.revocations,
        now: input.now,
        binding: input.binding,
        payerAddress: input.payerAddress,
      });
      if (checked.ok && checked.mandate.id === input.mandateId) return credential;
    }
    return undefined;
  } catch {
    return undefined;
  }
}
