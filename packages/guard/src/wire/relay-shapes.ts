import type { Challenge } from '@trick-or-trust/seal';

/** Challenge ids and pairing codes: 32 random bytes as unpadded base64url. */
const ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** `/^[A-Za-z0-9_-]{43}$/` */
export type ChallengeId = string;

export type PostChallengeBody = { challenge: Challenge }; // -> 201 { id: ChallengeId }
export type PostResponseBody = { jws: string }; // compact JWS
export type PostOfferBody = { agentDid: string; pairingCode: string }; // code: 43-char base64url
export type PostCredentialBody = { credential: string }; // SD-JWT VC

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** True for a 43-character base64url Challenge_Id or Binding_Offer id. */
export function isChallengeId(value: unknown): value is ChallengeId {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

/** Binding_Offer ids share the Challenge_Id format. */
export const isOfferId = isChallengeId;

/** True for a 43-character base64url pairing code. */
export function isPairingCode(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

/** Shape check only: the Seal validates the Challenge content. */
export function isPostChallengeBody(value: unknown): value is PostChallengeBody {
  return isRecord(value) && isRecord(value['challenge']);
}

export function isPostResponseBody(value: unknown): value is PostResponseBody {
  return isRecord(value) && isNonEmptyString(value['jws']);
}

export function isPostOfferBody(value: unknown): value is PostOfferBody {
  return (
    isRecord(value) && isNonEmptyString(value['agentDid']) && isPairingCode(value['pairingCode'])
  );
}

export function isPostCredentialBody(value: unknown): value is PostCredentialBody {
  return isRecord(value) && isNonEmptyString(value['credential']);
}

/** Relay_Origin: `https://host[:port]`, or `http://localhost[:port]` for development. No path. */
export function isRelayOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const schemeOk =
    url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost');
  return schemeOk && url.username === '' && url.password === '' && url.origin === value;
}
