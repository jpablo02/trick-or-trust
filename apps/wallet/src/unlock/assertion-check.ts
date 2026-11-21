/**
 * Assertion_Check: decides whether a WebAuthn assertion fully matches what the
 * Wallet asked for. Pure apart from WebCrypto's SHA-256. Never throws; any
 * failure, including malformed bytes, is a rejection.
 */

export interface AssertionInput {
  readonly credentialId: Uint8Array;
  readonly clientDataJSON: Uint8Array;
  readonly authenticatorData: Uint8Array;
}

export interface ExpectedAssertion {
  readonly credentialId: Uint8Array;
  readonly challenge: Uint8Array;
  readonly origin: string;
  readonly rpId: string;
}

export type AssertionRejection =
  | 'malformed'
  | 'credential_mismatch'
  | 'wrong_type'
  | 'challenge_mismatch'
  | 'origin_mismatch'
  | 'rp_mismatch'
  | 'not_user_verified';

export type AssertionCheckResult = { readonly ok: true } | { readonly ok: false; readonly reason: AssertionRejection };

const RP_ID_HASH_LENGTH = 32;
const USER_VERIFIED_FLAG = 0x04;

const reject = (reason: AssertionRejection): AssertionCheckResult => ({ ok: false, reason });

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] as number) ^ (b[i] as number);
  return diff === 0;
}

function base64UrlToBytes(text: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return undefined;
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function assertionCheck(
  result: AssertionInput,
  expected: ExpectedAssertion,
): Promise<AssertionCheckResult> {
  try {
    if (
      !(result?.credentialId instanceof Uint8Array) ||
      !(result.clientDataJSON instanceof Uint8Array) ||
      !(result.authenticatorData instanceof Uint8Array)
    ) {
      return reject('malformed');
    }
    if (!bytesEqual(result.credentialId, expected.credentialId)) return reject('credential_mismatch');

    let clientData: unknown;
    try {
      clientData = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(result.clientDataJSON));
    } catch {
      return reject('malformed');
    }
    if (typeof clientData !== 'object' || clientData === null || Array.isArray(clientData)) return reject('malformed');
    const cd = clientData as Record<string, unknown>;

    if (cd.type !== 'webauthn.get') return reject('wrong_type');
    if (typeof cd.challenge !== 'string') return reject('malformed');
    const challenge = base64UrlToBytes(cd.challenge);
    if (challenge === undefined || !bytesEqual(challenge, expected.challenge)) return reject('challenge_mismatch');
    if (cd.origin !== expected.origin) return reject('origin_mismatch');

    const data = result.authenticatorData;
    if (data.length < RP_ID_HASH_LENGTH + 1) return reject('malformed');
    const digest = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(expected.rpId)),
    );
    if (!bytesEqual(data.subarray(0, RP_ID_HASH_LENGTH), digest)) return reject('rp_mismatch');
    if (((data[RP_ID_HASH_LENGTH] as number) & USER_VERIFIED_FLAG) === 0) return reject('not_user_verified');

    return { ok: true };
  } catch {
    return reject('malformed');
  }
}
