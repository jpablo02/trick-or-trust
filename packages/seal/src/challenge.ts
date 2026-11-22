import { base64url } from 'jose';
import { guard } from './guard.js';
import { signJws, verifyJws } from './jws.js';
import { randomBytes } from './platform.js';
import { fail } from './reasons.js';
import type {
  Challenge,
  ChallengeResponse,
  PublicJwk,
  Result,
  SigningKey,
  SealContext,
} from './types.js';

export const CHALLENGE_JWS_TYP = 'ttt-challenge+jws';
export const CHALLENGE_DECLINE_JWS_TYP = 'ttt-challenge-decline+jws';
const NONCE_BYTES = 16;
const MIN_LIFETIME_SECONDS = 1;
const MAX_LIFETIME_SECONDS = 300;
const MAX_TEXT_LENGTH = 256;

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= MAX_TEXT_LENGTH;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isChallenge(value: unknown): value is Challenge {
  return (
    isRecord(value) &&
    typeof value['nonce'] === 'string' &&
    value['nonce'].length > 0 &&
    isText(value['audience']) &&
    isText(value['purpose']) &&
    typeof value['expiresAt'] === 'number' &&
    Number.isSafeInteger(value['expiresAt'])
  );
}

/** Creates a challenge with a fresh random nonce and an expiry of Clock time + lifetime. */
export function createChallenge(
  args: { audience: string; purpose: string; lifetimeSeconds: number },
  ctx: Pick<SealContext, 'clock'>,
): Result<Challenge> {
  try {
    if (!isRecord(args) || !isRecord(ctx) || typeof ctx.clock !== 'function') {
      return fail('invalid_input');
    }
    const { audience, purpose, lifetimeSeconds } = args;
    if (
      typeof lifetimeSeconds !== 'number' ||
      !Number.isInteger(lifetimeSeconds) ||
      lifetimeSeconds < MIN_LIFETIME_SECONDS ||
      lifetimeSeconds > MAX_LIFETIME_SECONDS
    ) {
      return fail('invalid_expiry');
    }
    if (!isText(audience) || !isText(purpose)) return fail('invalid_input');
    const now = ctx.clock();
    if (!Number.isSafeInteger(now)) return fail('invalid_input');
    const nonce = base64url.encode(randomBytes(NONCE_BYTES));
    return {
      ok: true,
      value: { nonce, audience, purpose, expiresAt: now + lifetimeSeconds * 1000 },
    };
  } catch {
    return fail('verification_error');
  }
}

/** Signs the nonce, audience and purpose of a challenge with the owner key. */
export const signChallenge: (args: {
  ownerKey: SigningKey;
  challenge: Challenge;
}) => Promise<Result<ChallengeResponse>> = guard(async (args) => {
  if (!isRecord(args) || !isChallenge(args.challenge)) return fail('invalid_input');
  const { nonce, audience, purpose } = args.challenge;
  const payload = new TextEncoder().encode(JSON.stringify({ nonce, aud: audience, purpose }));
  const signed = await signJws(args.ownerKey, payload, { typ: CHALLENGE_JWS_TYP });
  if (!signed.ok) return signed;
  return { ok: true, value: { jws: signed.value } };
});

/**
 * Verifies a challenge response. Order: signature, expiry, nonce, audience and purpose,
 * then `consume`. The nonce is compared against the challenge held by the verifier.
 * The store is touched only after every other check passed.
 */
export const verifyChallengeResponse: (
  args: { response: ChallengeResponse; challenge: Challenge; ownerKey: PublicJwk },
  ctx: SealContext,
) => Promise<Result<{ nonce: string }>> = guard(async (args, ctx) => {
  if (
    !isRecord(args) ||
    !isRecord(args.response) ||
    typeof args.response.jws !== 'string' ||
    !isChallenge(args.challenge) ||
    !isRecord(ctx) ||
    typeof ctx.clock !== 'function' ||
    !isRecord(ctx.nonceStore) ||
    typeof ctx.nonceStore.consume !== 'function'
  ) {
    return fail('invalid_input');
  }
  const { challenge } = args;

  const verified = await verifyJws(args.response.jws, args.ownerKey);
  if (!verified.ok) return verified;
  if (verified.value.header['typ'] !== CHALLENGE_JWS_TYP) return fail('invalid_signature');

  const now = ctx.clock();
  if (!Number.isSafeInteger(now)) return fail('invalid_input');
  if (now >= challenge.expiresAt) return fail('expired');

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(verified.value.payload));
  } catch {
    return fail('invalid_input');
  }
  if (!isRecord(payload)) return fail('invalid_input');
  // An approval never carries a decision claim; a decline payload must not pass as approval.
  if (Object.prototype.hasOwnProperty.call(payload, 'decision')) return fail('invalid_input');

  if (payload['nonce'] !== challenge.nonce) return fail('nonce_mismatch');
  if (payload['aud'] !== challenge.audience || payload['purpose'] !== challenge.purpose) {
    return fail('challenge_mismatch');
  }

  let outcome: 'consumed' | 'already_used';
  try {
    outcome = await ctx.nonceStore.consume(challenge.nonce);
  } catch {
    return fail('store_unavailable');
  }
  if (outcome === 'already_used') return fail('nonce_reused');
  if (outcome !== 'consumed') return fail('store_unavailable');
  return { ok: true, value: { nonce: challenge.nonce } };
});

/**
 * Signs a decline ("the owner said no") for a challenge. It uses its own JWS `typ` and a
 * `decision` claim, so it can never verify as an approval.
 */
export const signChallengeDecline: (args: {
  ownerKey: SigningKey;
  challenge: Challenge;
}) => Promise<Result<ChallengeResponse>> = guard(async (args) => {
  if (!isRecord(args) || !isChallenge(args.challenge)) return fail('invalid_input');
  const { nonce, audience, purpose } = args.challenge;
  const payload = new TextEncoder().encode(
    JSON.stringify({ nonce, aud: audience, purpose, decision: 'decline' }),
  );
  const signed = await signJws(args.ownerKey, payload, { typ: CHALLENGE_DECLINE_JWS_TYP });
  if (!signed.ok) return signed;
  return { ok: true, value: { jws: signed.value } };
});

/**
 * Verifies a challenge decline. Same order and failure reasons as `verifyChallengeResponse`,
 * with the decline `typ` and a `decision` of "decline" required.
 */
export const verifyChallengeDecline: (
  args: { response: ChallengeResponse; challenge: Challenge; ownerKey: PublicJwk },
  ctx: SealContext,
) => Promise<Result<{ nonce: string }>> = guard(async (args, ctx) => {
  if (
    !isRecord(args) ||
    !isRecord(args.response) ||
    typeof args.response.jws !== 'string' ||
    !isChallenge(args.challenge) ||
    !isRecord(ctx) ||
    typeof ctx.clock !== 'function' ||
    !isRecord(ctx.nonceStore) ||
    typeof ctx.nonceStore.consume !== 'function'
  ) {
    return fail('invalid_input');
  }
  const { challenge } = args;

  const verified = await verifyJws(args.response.jws, args.ownerKey);
  if (!verified.ok) return verified;
  if (verified.value.header['typ'] !== CHALLENGE_DECLINE_JWS_TYP) return fail('invalid_signature');

  const now = ctx.clock();
  if (!Number.isSafeInteger(now)) return fail('invalid_input');
  if (now >= challenge.expiresAt) return fail('expired');

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(verified.value.payload));
  } catch {
    return fail('invalid_input');
  }
  if (!isRecord(payload)) return fail('invalid_input');

  if (payload['nonce'] !== challenge.nonce) return fail('nonce_mismatch');
  if (payload['aud'] !== challenge.audience || payload['purpose'] !== challenge.purpose) {
    return fail('challenge_mismatch');
  }
  if (payload['decision'] !== 'decline') return fail('invalid_input');

  let outcome: 'consumed' | 'already_used';
  try {
    outcome = await ctx.nonceStore.consume(challenge.nonce);
  } catch {
    return fail('store_unavailable');
  }
  if (outcome === 'already_used') return fail('nonce_reused');
  if (outcome !== 'consumed') return fail('store_unavailable');
  return { ok: true, value: { nonce: challenge.nonce } };
});
