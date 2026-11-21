import { base64url } from 'jose';
import { isPublicJwk } from './did.js';
import { signEs256, verifyEs256 } from './platform.js';
import { fail } from './reasons.js';
import type { Failure, FailureReason, PrivateJwk, PublicJwk } from './types.js';

/**
 * Internal module (not exported from index.ts). Classifies a caller-provided signing key
 * (PrivateJwk or Signer), calls a Signer at most once per signature, and verifies what it
 * returns before the Seal uses it. Any Signer fault becomes a `SignerFault`.
 * No time limit: the caller owns cancellation of a pending Signer.
 */

/** Raised when a Signer throws, rejects, or returns anything that is not a valid signature. */
export class SignerFault extends Error {}

export type ResolvedKey =
  | { readonly kind: 'private'; readonly jwk: PrivateJwk }
  | {
      readonly kind: 'signer';
      readonly publicJwk: PublicJwk;
      readonly sign: (data: string) => Promise<string>;
      readonly state: { faulted: boolean };
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Classifies a caller-provided key. Returns undefined when it is neither a usable PrivateJwk nor a usable Signer. */
export function resolveSigningKey(value: unknown): ResolvedKey | undefined {
  try {
    if (!isRecord(value)) return undefined;
    const sign: unknown = value['sign'];
    if (typeof sign === 'function') {
      if (typeof value['d'] === 'string') return undefined;
      const publicJwk: unknown = value['publicJwk'];
      if (!isPublicJwk(publicJwk)) return undefined;
      const call = sign as (data: string) => Promise<string>;
      return {
        kind: 'signer',
        publicJwk: { kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x, y: publicJwk.y },
        sign: (data: string) => call.call(value, data),
        state: { faulted: false },
      };
    }
    if (typeof value['d'] !== 'string' || value['d'].length === 0) return undefined;
    const { d: _d, ...publicPart } = value;
    if (!isPublicJwk(publicPart)) return undefined;
    return { kind: 'private', jwk: value as unknown as PrivateJwk };
  } catch {
    return undefined;
  }
}

/** The public part of a resolved key (for did:jwk derivation). */
export function publicPartOf(key: ResolvedKey): PublicJwk {
  const source = key.kind === 'private' ? key.jwk : key.publicJwk;
  return { kty: source.kty, crv: source.crv, x: source.x, y: source.y };
}

const BASE64URL_ALPHABET = /^[A-Za-z0-9_-]+$/;

/** True for an unpadded, canonical base64url string that decodes to exactly 64 bytes. Never throws. */
export function isCanonicalEs256Signature(value: unknown): value is string {
  if (typeof value !== 'string' || !BASE64URL_ALPHABET.test(value)) return false;
  try {
    const bytes = base64url.decode(value);
    return bytes.length === 64 && base64url.encode(bytes) === value;
  } catch {
    return false;
  }
}

/** Returns the `(data) => Promise<signature>` callback used by the SD-JWT library and jws.ts. */
export function signWith(key: ResolvedKey): (data: string) => Promise<string> {
  if (key.kind === 'private') return (data) => signEs256(data, key.jwk);
  return async (data) => {
    let signature: unknown;
    try {
      signature = await key.sign(data);
    } catch {
      key.state.faulted = true;
      throw new SignerFault();
    }
    if (!isCanonicalEs256Signature(signature) || !(await verifyEs256(data, signature, key.publicJwk))) {
      key.state.faulted = true;
      throw new SignerFault();
    }
    return signature;
  };
}

/** True if a Signer fault was recorded for this key during the current call. */
export function wasFaulted(key: ResolvedKey): boolean {
  return key.kind === 'signer' && key.state.faulted;
}

/** Maps any caught error to a Failure: `invalid_signature` for a Signer fault, otherwise `fallback`. */
export function signingFailure(error: unknown, fallback: FailureReason, key?: ResolvedKey): Failure {
  if (error instanceof SignerFault || (key !== undefined && wasFaulted(key))) {
    return fail('invalid_signature');
  }
  return fail(fallback);
}
