import { signChallenge, signChallengeDecline } from '@trick-or-trust/seal';
import type { Challenge, ChallengeResponse } from '@trick-or-trust/seal';
import { createOwnerSigner } from '../signer.js';
import type { ActivityEntry, ChallengeOutcome, ChallengeRecord, KeyStore } from '../store/types.js';
import type { SigningDeps } from './deps.js';

export type ChallengeErrorCode =
  | 'invalid_shape'
  | 'expired'
  | 'already_decided'
  | 'unknown_challenge'
  | 'unlock_denied'
  | 'signing_failed'
  | 'store_failed';

export interface ChallengeError {
  code: ChallengeErrorCode;
  /** The gate or Seal reason when there is one. */
  reason?: string;
}

export type ChallengeResult<T> = { ok: true; value: T } | { ok: false; error: ChallengeError };

/** A challenge that passed shape validation and is awaiting the Owner's decision. */
export type PendingChallenge = Readonly<Challenge>;

type ReceiveDeps = { clock: () => number; store: KeyStore };

const MAX_FIELD = 256;

const fail = (code: ChallengeErrorCode, reason?: string): { ok: false; error: ChallengeError } => ({
  ok: false,
  error: reason === undefined ? { code } : { code, reason },
});

function text(v: unknown): v is string {
  return typeof v === 'string' && v.length >= 1 && v.length <= MAX_FIELD;
}

/** Pure shape check. Never throws. */
export function parseChallenge(raw: unknown): PendingChallenge | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (!text(r['nonce']) || !text(r['audience']) || !text(r['purpose'])) return undefined;
  const exp = r['expiresAt'];
  if (typeof exp !== 'number' || !Number.isSafeInteger(exp) || exp <= 0) return undefined;
  return Object.freeze({ nonce: r['nonce'], audience: r['audience'], purpose: r['purpose'], expiresAt: exp });
}

export function isExpired(c: PendingChallenge, now: number): boolean {
  return now >= c.expiresAt;
}

function activityFor(c: PendingChallenge, kind: ChallengeOutcome, at: number): ActivityEntry {
  return { at, kind, audience: c.audience, purpose: c.purpose };
}

/** Records an outcome and its activity entry in one transaction. Never throws. */
export async function recordOutcome(
  c: PendingChallenge,
  outcome: ChallengeOutcome,
  deps: { clock: () => number; store: Pick<KeyStore, 'recordChallengeOutcome'> },
): Promise<'recorded' | 'not_pending' | 'failed'> {
  try {
    const at = deps.clock();
    return await deps.store.recordChallengeOutcome(c.nonce, outcome, at, activityFor(c, outcome, at));
  } catch {
    return 'failed';
  }
}

/** Marks a pending challenge expired. Best effort: a store failure still leaves the challenge unsigned. */
export async function expireChallenge(c: PendingChallenge, deps: ReceiveDeps): Promise<void> {
  await recordOutcome(c, 'expired', deps);
}

/**
 * Checks that a challenge may still be signed: not expired and still pending in the store.
 * An expired challenge is marked expired. Shared by every flow that signs a challenge.
 */
export async function checkChallengeOpen(
  c: PendingChallenge,
  deps: ReceiveDeps,
): Promise<ChallengeResult<ChallengeRecord>> {
  if (isExpired(c, deps.clock())) {
    await expireChallenge(c, deps);
    return fail('expired');
  }
  let record: ChallengeRecord | undefined;
  try {
    record = await deps.store.getChallenge(c.nonce);
  } catch {
    return fail('store_failed');
  }
  if (record === undefined) return fail('unknown_challenge');
  if (record.state !== 'pending') return fail('already_decided');
  if (
    record.audience !== c.audience ||
    record.purpose !== c.purpose ||
    record.expiresAt !== c.expiresAt
  ) {
    return fail('unknown_challenge');
  }
  return { ok: true, value: record };
}

export async function receiveChallenge(
  raw: unknown,
  deps: ReceiveDeps,
): Promise<ChallengeResult<PendingChallenge>> {
  const c = parseChallenge(raw);
  if (c === undefined) return fail('invalid_shape');
  try {
    const existing = await deps.store.getChallenge(c.nonce);
    if (existing !== undefined && existing.state !== 'pending') return fail('already_decided');
    if (isExpired(c, deps.clock())) {
      if (existing !== undefined) await expireChallenge(c, deps);
      return fail('expired');
    }
    if (existing === undefined) {
      await deps.store.putChallenge({
        nonce: c.nonce,
        audience: c.audience,
        purpose: c.purpose,
        expiresAt: c.expiresAt,
        state: 'pending',
      });
    }
  } catch {
    return fail('store_failed');
  }
  return { ok: true, value: c };
}

export async function approveChallenge(
  c: PendingChallenge,
  deps: SigningDeps,
): Promise<ChallengeResult<{ response: ChallengeResponse }>> {
  const open = await checkChallengeOpen(c, deps);
  if (!open.ok) return open;

  const unlocked = await deps.gate.request(['challenge']);
  if (!unlocked.ok) return fail('unlock_denied', unlocked.reason);

  let response: ChallengeResponse;
  try {
    const signer = await createOwnerSigner({
      grant: unlocked.grant,
      step: 'challenge',
      ledger: deps.ledger,
      store: deps.store,
      clock: deps.clock,
    });
    const signed = await signChallenge({ ownerKey: signer, challenge: c });
    if (!signed.ok) return fail('signing_failed', signed.reason);
    response = signed.value;
  } catch {
    deps.ledger.release(unlocked.grant);
    return fail('signing_failed');
  }

  // The response is released only if the outcome write succeeds.
  const written = await recordOutcome(c, 'approved', deps);
  if (written === 'not_pending') return fail('already_decided');
  if (written === 'failed') return fail('store_failed');
  return { ok: true, value: { response } };
}

export interface DenyResult {
  recorded: 'recorded' | 'not_pending' | 'failed';
  /** A signed decline the caller may deliver to the Guard. Absent when none could be produced. */
  decline?: ChallengeResponse;
}

/**
 * Records the denial first (so the challenge is single-use), then tries to sign a decline.
 * A cancelled unlock, a signing error or an expired challenge never undoes the local denial.
 */
export async function denyChallenge(c: PendingChallenge, deps: SigningDeps): Promise<DenyResult> {
  const recorded = await recordOutcome(c, 'denied', deps);
  if (recorded !== 'recorded') return { recorded };
  if (isExpired(c, deps.clock())) return { recorded };

  const unlocked = await deps.gate.request(['challenge']);
  if (!unlocked.ok) return { recorded };

  try {
    const signer = await createOwnerSigner({
      grant: unlocked.grant,
      step: 'challenge',
      ledger: deps.ledger,
      store: deps.store,
      clock: deps.clock,
    });
    const signed = await signChallengeDecline({ ownerKey: signer, challenge: c });
    if (!signed.ok) {
      deps.ledger.release(unlocked.grant);
      return { recorded };
    }
    return { recorded, decline: signed.value };
  } catch {
    deps.ledger.release(unlocked.grant);
    return { recorded };
  }
}
