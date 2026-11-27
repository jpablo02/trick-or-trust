// Gatekeeper challenge parser of the pay tool (gatekeeper spec, Requirements 17.1, 17.2). Pure and total.
// Grammar: `v=1; aud=<origin>; nonce=<22 base64url>; exp=<unix seconds>` (four pairs, in this order).

/** Longest header value looked at; anything longer is `invalid` without being parsed. */
export const MAX_CHALLENGE_HEADER_LENGTH = 512;
/** The expiry may be at most this many seconds ahead of the clock. */
export const MAX_CHALLENGE_AHEAD_SECONDS = 300;

export interface Challenge {
  readonly audience: string;
  readonly nonce: string;
  /** Unix seconds. */
  readonly exp: number;
}

export type ParsedChallenge =
  | { readonly kind: 'none' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'challenge'; readonly challenge: Challenge };

export type ChallengeCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: 'challenge_invalid' | 'challenge_audience' | 'challenge_expired' };

const NONCE = /^[A-Za-z0-9_-]{22}$/;
// Origin characters: scheme, host, optional port. No whitespace, no `;`, no path.
const AUDIENCE = /^https?:\/\/[A-Za-z0-9.:[\]-]{1,253}$/;
const EXP = /^[0-9]{1,12}$/;

/**
 * `none` when the header is absent (null, undefined or an empty string), `invalid` when it is present but does
 * not match the grammar exactly. Never throws.
 */
export function parseChallengeHeader(value: unknown): ParsedChallenge {
  try {
    if (value === undefined || value === null || value === '') return { kind: 'none' };
    if (typeof value !== 'string' || value.length > MAX_CHALLENGE_HEADER_LENGTH) return { kind: 'invalid' };
    const parts = value.split('; ');
    if (parts.length !== 4) return { kind: 'invalid' };
    const [v, aud, nonce, exp] = parts as [string, string, string, string];
    if (v !== 'v=1') return { kind: 'invalid' };
    if (!aud.startsWith('aud=') || !nonce.startsWith('nonce=') || !exp.startsWith('exp=')) return { kind: 'invalid' };
    const audience = aud.slice(4);
    const nonceValue = nonce.slice(6);
    const expText = exp.slice(4);
    if (!AUDIENCE.test(audience) || !NONCE.test(nonceValue) || !EXP.test(expText)) return { kind: 'invalid' };
    return { kind: 'challenge', challenge: { audience, nonce: nonceValue, exp: Number(expText) } };
  } catch {
    return { kind: 'invalid' };
  }
}

/**
 * Accepts a challenge only if its audience equals the canonical origin that was asked, its expiry is in the
 * future and at most 300 s ahead, and its nonce is well formed. `nowSeconds` comes from the injected clock.
 */
export function checkChallenge(challenge: Challenge, askedOrigin: string, nowSeconds: number): ChallengeCheck {
  if (
    typeof challenge?.nonce !== 'string' ||
    !NONCE.test(challenge.nonce) ||
    !Number.isSafeInteger(challenge.exp) ||
    !Number.isFinite(nowSeconds)
  ) {
    return { ok: false, code: 'challenge_invalid' };
  }
  if (challenge.audience !== askedOrigin) return { ok: false, code: 'challenge_audience' };
  if (challenge.exp <= nowSeconds || challenge.exp > nowSeconds + MAX_CHALLENGE_AHEAD_SECONDS) {
    return { ok: false, code: 'challenge_expired' };
  }
  return { ok: true };
}
