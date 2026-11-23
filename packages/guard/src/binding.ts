// Owner key from the binding (Requirement 12). Verifies the stored Binding_Credential with the Seal
// and returns the Owner_Key. The Guard never signs; it only reads the store.
import {
  didToJwk,
  emptyRevocationList,
  jwkToDid,
  parseRevocationList,
  verifyBinding,
  type Did,
  type PublicJwk,
  type RevocationList,
} from '@trick-or-trust/seal';
import type { DenyCode } from './core/deny.js';
import { denyCodeForSealFailure } from './core/deny.js';
import type { Clock, Dpapi, Fs } from './deps.js';
import { readAgentIdentity, readBindingCredential, resolveStoreDir } from './keystore.js';

/** `verifyBinding` must answer within this time (Requirement 12.5). */
export const VERIFY_BINDING_TIMEOUT_MS = 5000;
export const MAX_REVOCATION_FILE_BYTES = 1024 * 1024;

export interface LoadBindingInput {
  readonly clock: Clock;
  readonly fs: Fs;
  /** `TTT_AGENT_STORE` after config merge. */
  readonly agentStore?: string | undefined;
  /** `TTT_GUARD_REVOCATIONS` after config merge. */
  readonly revocationsPath?: string | undefined;
  /** Needed to read a V2 (DPAPI-protected) key file. */
  readonly dpapi?: Dpapi | undefined;
}

export interface LoadedBinding {
  readonly ownerKey: PublicJwk;
  readonly agentDid: Did;
  readonly bindingId: string;
}

export type LoadBindingResult =
  | { readonly ok: true; readonly value: LoadedBinding }
  | { readonly ok: false; readonly code: DenyCode };

const deny = (code: DenyCode): LoadBindingResult => ({ ok: false, code });

async function loadRevocations(
  fs: Fs,
  path: string | undefined,
): Promise<{ ok: true; value: RevocationList } | { ok: false }> {
  if (path === undefined || path.length === 0) return { ok: true, value: emptyRevocationList() };
  let text: string;
  try {
    text = await fs.readFile(path, MAX_REVOCATION_FILE_BYTES);
  } catch {
    return { ok: false };
  }
  const parsed = parseRevocationList(text);
  return parsed.ok ? { ok: true, value: parsed.value } : { ok: false };
}

type Verified = Awaited<ReturnType<typeof verifyBinding>>;

/** Runs `verifyBinding` and gives up after 5 s. A throw or a timeout yields `undefined`. */
async function verifyWithin(clock: Clock, run: () => Promise<Verified>): Promise<Verified | undefined> {
  const abort = new AbortController();
  const timeout = clock.sleep(VERIFY_BINDING_TIMEOUT_MS, abort.signal).then(
    () => undefined,
    () => undefined,
  );
  const work = run().then(
    (r): Verified | undefined => r,
    () => undefined,
  );
  try {
    return await Promise.race([work, timeout]);
  } finally {
    abort.abort();
  }
}

export async function loadBinding(input: LoadBindingInput): Promise<LoadBindingResult> {
  const { clock, fs } = input;
  const storeDir = resolveStoreDir(fs, input.agentStore);

  const identity = await readAgentIdentity(fs, storeDir, input.dpapi);
  if (!identity.ok) return deny('key_store_unreadable');

  const credential = await readBindingCredential(fs, storeDir);
  if (!credential.ok) {
    if (credential.reason === 'missing') return deny('binding_missing');
    return deny(credential.reason === 'unreadable' ? 'key_store_unreadable' : 'binding_invalid');
  }

  const revocations = await loadRevocations(fs, input.revocationsPath);
  if (!revocations.ok) return deny('revocation_unreadable');

  const verified = await verifyWithin(clock, () =>
    verifyBinding({ credential: credential.value, revocations: revocations.value }, { clock: clock.now }),
  );
  if (verified === undefined) return deny('binding_unverifiable');
  if (!verified.ok) return deny(denyCodeForSealFailure(verified.reason, 'binding'));

  const claims = verified.value;
  const { agentDid } = identity.value;
  if (claims.sub !== agentDid) return deny('binding_invalid');
  const cnfDid = jwkToDid(claims.cnf.jwk);
  if (!cnfDid.ok || cnfDid.value !== agentDid) return deny('binding_invalid');

  const owner = didToJwk(claims.iss);
  if (!owner.ok) return deny('binding_invalid');

  return { ok: true, value: { ownerKey: owner.value, agentDid, bindingId: claims.id } };
}
