import { CompactSign, compactVerify, importJWK } from 'jose';
import { fail } from './reasons.js';
import type { PrivateJwk, PublicJwk, Result } from './types.js';

/** Protected header members accepted and produced by the Seal. `alg` is always ES256. */
export interface JwsHeader {
  readonly typ?: string;
  readonly [member: string]: unknown;
}

export interface VerifiedJws {
  readonly header: Record<string, unknown>;
  readonly payload: Uint8Array;
}

const ALG = 'ES256';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Signs `payload` as a compact JWS with ES256. The `alg` header is always forced to ES256.
 * Returns `invalid_jwk` for an unusable key and `invalid_input` for any other failure.
 */
export async function signJws(
  key: PrivateJwk,
  payload: Uint8Array,
  header: JwsHeader = {},
): Promise<Result<string>> {
  let cryptoKey;
  try {
    cryptoKey = await importJWK(key, ALG);
  } catch {
    return fail('invalid_jwk');
  }
  try {
    const jws = await new CompactSign(payload)
      .setProtectedHeader({ ...header, alg: ALG })
      .sign(cryptoKey);
    return { ok: true, value: jws };
  } catch {
    return fail('invalid_input');
  }
}

/**
 * Verifies a compact JWS against a public key, accepting only ES256.
 * Returns `invalid_jwk` for an unusable key and `invalid_signature` for any other failure
 * (malformed token, wrong algorithm, bad signature).
 */
export async function verifyJws(jws: string, key: PublicJwk): Promise<Result<VerifiedJws>> {
  let cryptoKey;
  try {
    cryptoKey = await importJWK(key, ALG);
  } catch {
    return fail('invalid_jwk');
  }
  try {
    const { protectedHeader, payload } = await compactVerify(jws, cryptoKey, {
      algorithms: [ALG],
    });
    if (!isRecord(protectedHeader)) return fail('invalid_signature');
    return { ok: true, value: { header: { ...protectedHeader }, payload } };
  } catch {
    return fail('invalid_signature');
  }
}
