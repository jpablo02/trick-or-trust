import { base64url } from 'jose';
import type { PrivateJwk, PublicJwk } from './types.js';

/**
 * Internal platform adapter (not exported from index.ts). The only module that touches
 * `globalThis.crypto`, `TextEncoder` and `TextDecoder`. Works in Node.js 22 and in browsers.
 * No custom crypto: it only calls WebCrypto digest, importKey, sign and verify.
 */

const ECDSA_P256 = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const ECDSA_SHA256 = { name: 'ECDSA', hash: 'SHA-256' } as const;

/** Returns `n` cryptographically secure random bytes. */
export function randomBytes(n: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(n));
}

/** SHA-256 of a string (UTF-8) or of bytes. */
export async function sha256(data: string | Uint8Array): Promise<Uint8Array> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
}

/** ES256 signature (base64url, IEEE P1363 r||s) over `data`. Rejects on an invalid key. */
export async function signEs256(data: string, jwk: PrivateJwk): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey(
    'jwk',
    { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d },
    ECDSA_P256,
    false,
    ['sign'],
  );
  const signature = await globalThis.crypto.subtle.sign(
    ECDSA_SHA256,
    key,
    new TextEncoder().encode(data),
  );
  return base64url.encode(new Uint8Array(signature));
}

/** Verifies an ES256 signature (base64url, IEEE P1363) over `data`. Never throws. */
export async function verifyEs256(data: string, sig: string, jwk: PublicJwk): Promise<boolean> {
  try {
    const key = await globalThis.crypto.subtle.importKey(
      'jwk',
      { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
      ECDSA_P256,
      false,
      ['verify'],
    );
    return await globalThis.crypto.subtle.verify(
      ECDSA_SHA256,
      key,
      base64url.decode(sig),
      new TextEncoder().encode(data),
    );
  } catch {
    return false;
  }
}

/** Decodes a base64url JWT segment into a plain JSON object, or `undefined`. Never throws. */
export function decodeJwtSegment(segment: string | undefined): Record<string, unknown> | undefined {
  if (segment === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(base64url.decode(segment)));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}
