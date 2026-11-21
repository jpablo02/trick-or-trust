import { decodeProtectedHeader, importJWK, jwtVerify } from 'jose';
import type { JWK } from 'jose';
import { didToJwk } from '@trick-or-trust/seal';
import type { Did } from '@trick-or-trust/seal';
import { IAT_TOLERANCE_MS } from './constants.js';

export const PROOF_TYP = 'openid4vci-proof+jwt';
/** Maximum Proof_JWT size in characters (4 KiB). */
export const MAX_PROOF_LENGTH = 4096;

export interface ProofOk {
  subject: Did;
  nonce: string;
}

export type ProofResult = { ok: true; value: ProofOk } | { ok: false; error: 'invalid_proof' };

const FAIL: ProofResult = { ok: false, error: 'invalid_proof' };
const FORBIDDEN_HEADERS = ['jwk', 'x5c', 'jku', 'd'] as const;

/**
 * Verifies an OID4VCI Proof_JWT. The signing key is the `did:jwk` in `kid`.
 * Never throws: every failure maps to `invalid_proof`. The nonce is returned
 * unchecked; the credential handler consumes it.
 */
export async function verifyProofJwt(
  proof: unknown,
  expect: { issuer: string; now: number },
): Promise<ProofResult> {
  try {
    if (typeof proof !== 'string' || proof.length === 0 || proof.length > MAX_PROOF_LENGTH) return FAIL;
    if (proof.split('.').length !== 3) return FAIL;

    const header = decodeProtectedHeader(proof) as Record<string, unknown>;
    if (header['typ'] !== PROOF_TYP) return FAIL;
    if (header['alg'] !== 'ES256') return FAIL;
    const kid = header['kid'];
    if (typeof kid !== 'string') return FAIL;
    for (const name of FORBIDDEN_HEADERS) {
      if (name in header) return FAIL;
    }

    const jwk = didToJwk(kid);
    if (!jwk.ok) return FAIL;
    const key = await importJWK(jwk.value as unknown as JWK, 'ES256');

    const { payload } = await jwtVerify(proof, key, {
      algorithms: ['ES256'],
      audience: expect.issuer,
      typ: PROOF_TYP,
      currentDate: new Date(expect.now),
    });

    const iat = payload.iat;
    if (typeof iat !== 'number' || !Number.isFinite(iat)) return FAIL;
    if (iat * 1000 > expect.now + IAT_TOLERANCE_MS) return FAIL;
    const nonce = payload['nonce'];
    if (typeof nonce !== 'string') return FAIL;

    return { ok: true, value: { subject: kid as Did, nonce } };
  } catch {
    return FAIL;
  }
}
