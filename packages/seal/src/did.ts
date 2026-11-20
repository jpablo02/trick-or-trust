import { base64url } from 'jose';
import { fail } from './reasons.js';
import type { Did, PublicJwk, Result } from './types.js';

const DID_PREFIX = 'did:jwk:';
const MAX_DID_LENGTH = 4096;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
/** 32-byte P-256 coordinate in unpadded base64url. */
const COORDINATE = /^[A-Za-z0-9_-]{43}$/;
/** JWK members that carry private key material (RFC 7517, 7518). */
const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasPrivateMember(obj: Record<string, unknown>): boolean {
  return PRIVATE_MEMBERS.some((m) => Object.prototype.hasOwnProperty.call(obj, m));
}

/** True for a P-256 EC JWK with `x` and `y` and no private members. */
export function isPublicJwk(value: unknown): value is PublicJwk {
  if (!isRecord(value)) return false;
  if (hasPrivateMember(value)) return false;
  return (
    value['kty'] === 'EC' &&
    value['crv'] === 'P-256' &&
    typeof value['x'] === 'string' &&
    COORDINATE.test(value['x']) &&
    typeof value['y'] === 'string' &&
    COORDINATE.test(value['y'])
  );
}

/** Encodes a public JWK as `did:jwk:` using the canonical `{ crv, kty, x, y }` member set. */
export function jwkToDid(jwk: unknown): Result<Did> {
  if (!isPublicJwk(jwk)) return fail('invalid_jwk');
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  const encoded = base64url.encode(new TextEncoder().encode(canonical));
  const did = `${DID_PREFIX}${encoded}` as Did;
  if (did.length > MAX_DID_LENGTH) return fail('invalid_jwk');
  return { ok: true, value: did };
}

/** Decodes a `did:jwk:` identifier locally into its canonical public JWK. */
export function didToJwk(did: unknown): Result<PublicJwk> {
  if (typeof did !== 'string' || did.length > MAX_DID_LENGTH || !did.startsWith(DID_PREFIX)) {
    return fail('invalid_did');
  }
  const encoded = did.slice(DID_PREFIX.length);
  if (encoded.length === 0 || !BASE64URL.test(encoded)) return fail('invalid_did');

  let parsed: unknown;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(base64url.decode(encoded));
    parsed = JSON.parse(text);
  } catch {
    return fail('invalid_did');
  }
  if (!isRecord(parsed) || !isPublicJwk(parsed)) return fail('invalid_did');
  return { ok: true, value: { kty: parsed.kty, crv: parsed.crv, x: parsed.x, y: parsed.y } };
}
