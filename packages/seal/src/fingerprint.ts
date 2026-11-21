import { didToJwk } from './did.js';
import { sha256 } from './platform.js';
import { fail } from './reasons.js';
import type { Result } from './types.js';

const FINGERPRINT_BYTES = 8;

/**
 * Short, human-comparable fingerprint of a `did:jwk`: the first 8 bytes of the SHA-256 of the DID
 * string, as upper-case hex in four hyphen-separated groups of four (`XXXX-XXXX-XXXX-XXXX`).
 * Fails with `invalid_did` when the input does not decode with `didToJwk`.
 */
export async function ownerFingerprint(did: unknown): Promise<Result<string>> {
  if (!didToJwk(did).ok) return fail('invalid_did');
  const digest = await sha256(did as string);
  const hex = Array.from(digest.slice(0, FINGERPRINT_BYTES), (b) =>
    b.toString(16).padStart(2, '0'),
  )
    .join('')
    .toUpperCase();
  return { ok: true, value: hex.match(/.{4}/g)!.join('-') };
}
