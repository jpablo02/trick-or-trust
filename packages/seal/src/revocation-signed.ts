import { base64url } from 'jose';
import { didToJwk, jwkToDid } from './did.js';
import { signJws, verifyJws } from './jws.js';
import { fail } from './reasons.js';
import { parseRevocationList, serializeRevocationList } from './revocation.js';
import { publicPartOf, resolveSigningKey } from './signer.js';
import type { Clock, Did, Result, RevocationList, SigningKey } from './types.js';

/** JWS `typ` of a signed revocation list. Differs from every other `typ` of the Seal. */
export const REVOCATION_LIST_JWS_TYP = 'ttt-revocation-list+jws';
export const MAX_SIGNED_LIST_IDS = 1000;
export const MAX_SIGNED_LIST_BYTES = 96 * 1024;

export interface SignedRevocationList {
  /** Sorted, unique ids. */
  readonly list: RevocationList;
  /** Positive safe integer. */
  readonly version: number;
  /** Seconds. */
  readonly iat: number;
  readonly owner: Did;
}

export type Acceptance = { kind: 'accept' } | { kind: 'unchanged' } | { kind: 'rollback' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

/** Decodes the protected header of a compact JWS without verifying it. */
function peekTyp(jws: string): unknown {
  const parts = jws.split('.');
  if (parts.length !== 3) return undefined;
  try {
    const header: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(base64url.decode(parts[0] as string)),
    );
    return isRecord(header) ? header['typ'] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Signs `{ v: 1, ids, version, iat, iss }` as a compact JWS with the owner key (a PrivateJwk or a
 * Signer). The ids are sorted and made unique. Never throws.
 */
export async function signRevocationList(
  args: { ownerKey: SigningKey; ownerDid: Did; ids: readonly string[]; version: number },
  ctx: { clock: Clock },
): Promise<Result<{ jws: string }>> {
  try {
    if (!isRecord(args) || !isRecord(ctx) || typeof ctx.clock !== 'function') {
      return fail('invalid_input');
    }
    const { ownerKey, ownerDid, ids, version } = args;
    if (!isVersion(version) || !Array.isArray(ids)) return fail('invalid_input');
    if (ids.length > MAX_SIGNED_LIST_IDS * 2) return fail('invalid_revocation_list');
    const resolved = resolveSigningKey(ownerKey);
    if (resolved === undefined) return fail('invalid_jwk');
    const own = jwkToDid(publicPartOf(resolved));
    if (!own.ok) return own;
    if (typeof ownerDid !== 'string' || own.value !== ownerDid) return fail('invalid_did');

    const parsed = parseRevocationList(JSON.stringify({ v: 1, ids }));
    if (!parsed.ok) return parsed;
    if (parsed.value.ids.length > MAX_SIGNED_LIST_IDS) return fail('invalid_revocation_list');

    const now = ctx.clock();
    if (!Number.isSafeInteger(now) || now < 0) return fail('invalid_input');
    const payload = new TextEncoder().encode(
      JSON.stringify({
        v: 1,
        ids: parsed.value.ids,
        version,
        iat: Math.floor(now / 1000),
        iss: ownerDid,
      }),
    );
    const signed = await signJws(ownerKey, payload, { typ: REVOCATION_LIST_JWS_TYP });
    if (!signed.ok) return signed;
    if (signed.value.length > MAX_SIGNED_LIST_BYTES) return fail('invalid_revocation_list');
    return { ok: true, value: { jws: signed.value } };
  } catch {
    return fail('verification_error');
  }
}

/**
 * Total. Checks, in order: size, expected DID and its key, header `typ`, signature, payload
 * (`v`, ids, `version`, `iat`) and `iss === expectedOwner`. Never throws.
 */
export async function verifyRevocationList(args: {
  jws: string;
  expectedOwner: string;
}): Promise<Result<SignedRevocationList>> {
  try {
    if (!isRecord(args)) return fail('invalid_input');
    const { jws, expectedOwner } = args;
    if (typeof jws !== 'string' || typeof expectedOwner !== 'string') return fail('invalid_input');
    if (jws.length > MAX_SIGNED_LIST_BYTES) return fail('invalid_revocation_list');
    const key = didToJwk(expectedOwner);
    if (!key.ok) return key;
    if (peekTyp(jws) !== REVOCATION_LIST_JWS_TYP) return fail('invalid_input');

    const verified = await verifyJws(jws, key.value);
    if (!verified.ok) return verified;
    if (verified.value.header['typ'] !== REVOCATION_LIST_JWS_TYP) return fail('invalid_input');

    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(verified.value.payload));
    } catch {
      return fail('invalid_revocation_list');
    }
    if (!isRecord(payload)) return fail('invalid_revocation_list');
    const { v, ids, version, iat, iss } = payload;
    if (v !== 1 || !Array.isArray(ids) || ids.length > MAX_SIGNED_LIST_IDS) {
      return fail('invalid_revocation_list');
    }
    const parsed = parseRevocationList(JSON.stringify({ v, ids }));
    if (!parsed.ok) return parsed;
    // Ids must already be sorted and unique: the signed text is canonical.
    if (parsed.value.ids.length !== ids.length || parsed.value.ids.some((id, i) => id !== ids[i])) {
      return fail('invalid_revocation_list');
    }
    if (!isVersion(version)) return fail('invalid_revocation_list');
    if (typeof iat !== 'number' || !Number.isSafeInteger(iat) || iat < 0) {
      return fail('invalid_revocation_list');
    }
    if (iss !== expectedOwner) return fail('invalid_revocation_list');
    return {
      ok: true,
      value: { list: parsed.value, version, iat, owner: expectedOwner as Did },
    };
  } catch {
    return fail('verification_error');
  }
}

/**
 * Pure. No cache accepts; a higher version accepts; the same version with the same content is
 * unchanged; anything else (lower version, same version with other content) is a rollback.
 */
export function acceptRevocationList(
  cached: SignedRevocationList | undefined,
  candidate: SignedRevocationList,
): Acceptance {
  if (cached === undefined) return { kind: 'accept' };
  if (candidate.version > cached.version) return { kind: 'accept' };
  if (
    candidate.version === cached.version &&
    serializeRevocationList(candidate.list) === serializeRevocationList(cached.list)
  ) {
    return { kind: 'unchanged' };
  }
  return { kind: 'rollback' };
}
