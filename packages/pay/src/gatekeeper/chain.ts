// Chain builder of the pay tool (gatekeeper spec, Requirements 17.4 to 17.6 and 17.11).
// Loads the person presentation and the binding, verifies both again against the clock and the revocation list, loads the
// agent identity key only for the signing of the key-binding proof and drops it at once, and returns the two header values.
// Nothing here logs or prints; every failure is a fixed code with no detail.
import {
  readAgentIdentity,
  readBindingCredential,
  readKeyFile,
  type Dpapi,
} from '@trick-or-trust/guard';
import {
  createPresentation,
  didToJwk,
  isPublicJwk,
  jwkToDid,
  verifyBinding,
  type PrivateJwk,
  type RevocationList,
} from '@trick-or-trust/seal';
import { checkPerson } from '../delivery.js';
import type { PayFs } from '../deps.js';
import { readPersonStore } from '../person-store.js';

/** Size limits of the header values (design, "Presentation"). */
export const MAX_CHAIN_HEADER_BYTES = 6144;
export const MAX_APPROVAL_HEADER_BYTES = 3072;

export type ChainErrorCode =
  | 'person_missing'
  | 'person_expired'
  | 'person_invalid'
  | 'revocation_unavailable'
  | 'chain_unavailable';

/** The Owner's signed answer to a purchase outside the mandate. */
export interface ChainApproval {
  readonly challenge: { readonly nonce: string; readonly audience: string; readonly purpose: string };
  /** Compact JWS signed by the Owner. */
  readonly jws: string;
}

export interface BuildChainInput {
  readonly fs: PayFs;
  readonly storeDir: string;
  readonly dpapi?: Dpapi;
  /** Epoch milliseconds from the injected clock. */
  readonly clock: () => number;
  /** The Gatekeeper challenge being answered: its nonce and its audience (the canonical origin). */
  readonly challenge: { readonly nonce: string; readonly audience: string };
  /** The verified mandate credential that covers this payment. */
  readonly mandateCredential: string;
  /** `TTT_REGISTRY_DID`. */
  readonly registryDid: string | undefined;
  /** The verified revocation list, or `undefined` when there is none. */
  readonly revocations: RevocationList | undefined;
  /** Present only when the Owner approved a purchase outside the mandate. */
  readonly approval?: ChainApproval;
}

export type BuiltChain =
  | { readonly ok: true; readonly headers: { readonly chain: string; readonly approval?: string } }
  | { readonly ok: false; readonly code: ChainErrorCode };

const UNAVAILABLE: BuiltChain = { ok: false, code: 'chain_unavailable' };
const TOKEN = /^[A-Za-z0-9._~-]+$/;
const NONCE = /^[A-Za-z0-9_-]{1,256}$/;
const COMPACT_JWS = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/** `TTT-Chain` value. Pure. */
export function formatChainHeader(parts: { nonce: string; person: string; binding: string; agent: string }): string {
  return `v=1; nonce=${parts.nonce}; person=${parts.person}; binding=${parts.binding}; agent=${parts.agent}`;
}

/** `TTT-Approval` value. Pure. The header carries no expiry: the Owner does not sign one. */
export function formatApprovalHeader(approval: ChainApproval): string {
  const { nonce, audience, purpose } = approval.challenge;
  const challenge = Buffer.from(JSON.stringify({ nonce, audience, purpose }), 'utf8').toString('base64url');
  return `v=1; challenge=${challenge}; answer=${approval.jws}`;
}

/** The private JWK of the identity key. The caller must drop it. `undefined` on any fault. */
async function loadSigningKey(fs: PayFs, storeDir: string, dpapi: Dpapi | undefined, agentDid: string): Promise<PrivateJwk | undefined> {
  const file = await readKeyFile(fs, storeDir);
  if (!file.ok) return undefined;
  const key = file.value;
  let jwk: unknown;
  if (key.v === 1) {
    jwk = key.privateJwk;
  } else {
    if (dpapi === undefined || fs.platform() !== 'win32') return undefined;
    const plain = await dpapi.unprotect(key.blob);
    if (!plain.ok) return undefined;
    jwk = JSON.parse(Buffer.from(plain.value, 'base64').toString('utf8'));
  }
  if (typeof jwk !== 'object' || jwk === null) return undefined;
  const record = jwk as Record<string, unknown>;
  const d = record['d'];
  const publicPart = { kty: record['kty'], crv: record['crv'], x: record['x'], y: record['y'] };
  if (typeof d !== 'string' || d.length === 0 || !isPublicJwk(publicPart)) return undefined;
  const did = jwkToDid(publicPart);
  if (!did.ok || did.value !== agentDid) return undefined;
  return { ...publicPart, d };
}

/**
 * Builds the header values for the paid retry. The caller calls this only after the payment decision allowed (or the
 * Owner approved) and the ledger recorded the amount. Never throws.
 */
export async function buildChain(input: BuildChainInput): Promise<BuiltChain> {
  let holderKey: PrivateJwk | undefined;
  try {
    const { fs, storeDir, challenge } = input;
    if (!NONCE.test(challenge.nonce) || challenge.audience.length === 0 || !TOKEN.test(input.mandateCredential)) return UNAVAILABLE;
    const now = input.clock();

    // Binding: load, verify again with the clock and the list, and check that it is bound to this agent's key.
    const binding = await readBindingCredential(fs, storeDir);
    if (!binding.ok || !TOKEN.test(binding.value)) return UNAVAILABLE;
    if (input.revocations === undefined) return { ok: false, code: 'revocation_unavailable' };
    const verifiedBinding = await verifyBinding({ credential: binding.value, revocations: input.revocations }, { clock: () => now });
    if (!verifiedBinding.ok) return UNAVAILABLE;
    const ownerKey = didToJwk(verifiedBinding.value.iss);
    if (!ownerKey.ok) return UNAVAILABLE;

    const identity = await readAgentIdentity(fs, storeDir, input.dpapi);
    if (!identity.ok) return UNAVAILABLE;
    const boundAgent = jwkToDid(verifiedBinding.value.cnf.jwk);
    if (!boundAgent.ok || boundAgent.value !== identity.value.agentDid) return UNAVAILABLE;

    // Person presentation: load and verify again at each use.
    const stored = await readPersonStore(fs, storeDir);
    if (!stored.ok) return { ok: false, code: stored.code === 'person_missing' ? 'person_missing' : 'person_invalid' };
    const person = await checkPerson({
      presentation: stored.presentation,
      registryDid: input.registryDid,
      revocations: input.revocations,
      now,
      ownerKey: ownerKey.value,
    });
    if (!person.ok) {
      if (person.check === 'expiry') return { ok: false, code: 'person_expired' };
      if (person.check === 'revocation_list') return { ok: false, code: 'revocation_unavailable' };
      return { ok: false, code: 'person_invalid' };
    }

    // The key is decrypted only for this signing.
    holderKey = await loadSigningKey(fs, storeDir, input.dpapi, identity.value.agentDid);
    if (holderKey === undefined) return UNAVAILABLE;
    const presented = await createPresentation(
      { holderKey, credential: input.mandateCredential, claims: [], nonce: challenge.nonce, audience: challenge.audience },
      { clock: () => now },
    );
    holderKey = undefined;
    if (!presented.ok || !TOKEN.test(presented.value.presentation)) return UNAVAILABLE;

    const chain = formatChainHeader({
      nonce: challenge.nonce,
      person: stored.presentation,
      binding: binding.value,
      agent: presented.value.presentation,
    });
    if (bytes(chain) > MAX_CHAIN_HEADER_BYTES) return UNAVAILABLE;

    if (input.approval === undefined) return { ok: true, headers: { chain } };
    if (!COMPACT_JWS.test(input.approval.jws)) return UNAVAILABLE;
    const approval = formatApprovalHeader(input.approval);
    if (bytes(approval) > MAX_APPROVAL_HEADER_BYTES) return UNAVAILABLE;
    return { ok: true, headers: { chain, approval } };
  } catch {
    return UNAVAILABLE;
  } finally {
    holderKey = undefined;
  }
}
