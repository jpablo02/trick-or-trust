// The ask path for a Gatekeeper seller (gatekeeper spec, Requirement 22.1, 22.2, 22.6, 22.7; design D-8, D-9).
// Same Owner flow as `../approval.ts` (Guard pause and cooldown, `askOwner`, denial recording), with three differences:
//   1. only `over_payment_limit` and `over_daily_limit` are asked; any other reason is `gatekeeper_requires_mandate`;
//   2. the purpose is `ttt-pay/2`, built by the Seal from facts, and it carries the Library nonce;
//   3. the deadline is `min(existing deadline, challenge expiry - 10 s)`, and under 20 s left is `challenge_too_short`.
// On approval the evidence (the signed Challenge and the Owner's answer) is returned to the caller for this call
// only. This module never writes it to disk, never logs it and never puts it in a tool result. It also does not
// touch the Spend_Ledger: the caller records the payment after an approval, as it does after an `allow`.
import { askOwner, COOLDOWN_CODES, isCoolingDown, isPaused, loadDenials, recordDenial, type AskEvidence } from '@trick-or-trust/guard';
import { buildGatekeeperPurpose, type GatekeeperPurposeReason } from '@trick-or-trust/seal';
import type { ApprovalContext } from '../approval.js';
import { askAvailability, MIN_ASK_SECONDS } from '../config.js';
import type { AskReason } from '../decide.js';
import { payCodeFromDeny, type PayErrorCode } from '../errors.js';
import { paymentHash } from '../purpose.js';
import type { PaymentRequirement } from '../requirement.js';
import type { Challenge } from './challenge.js';

/** The approval deadline ends this many seconds before the Library challenge expires. */
export const CHALLENGE_EXPIRY_MARGIN_SECONDS = 10;

/** Pay-side context of the ask path. The ledger is not needed: this module records nothing. */
export type GatekeeperApprovalContext = Omit<ApprovalContext, 'ledger'>;

export interface GatekeeperApprovalRequest {
  /** Canonical origin of the shop; also the audience of `challenge`. */
  readonly origin: string;
  readonly requirement: PaymentRequirement;
  /** From `decidePayment` (`kind: 'ask'`). */
  readonly reason: AskReason;
  /** The checked Library challenge. Its nonce goes into the purpose, its expiry (unix seconds) caps the deadline. */
  readonly challenge: Challenge;
}

export type GatekeeperApprovalOutcome =
  | { readonly ok: true; readonly challengeId: string; readonly evidence: AskEvidence }
  | { readonly ok: false; readonly code: PayErrorCode; readonly challengeId: string };

const refuse = (code: PayErrorCode, challengeId = ''): GatekeeperApprovalOutcome => ({ ok: false, code, challengeId });

/** True for the two reasons the Owner may approve at a Gatekeeper shop. */
export function isApprovableReason(reason: unknown): reason is GatekeeperPurposeReason {
  return reason === 'over_payment_limit' || reason === 'over_daily_limit';
}

/** `min(deadlineAt, challengeExp * 1000 - 10 s)` in epoch milliseconds. Pure. */
export function gatekeeperDeadline(deadlineAt: number, challengeExpSeconds: number): number {
  return Math.min(deadlineAt, challengeExpSeconds * 1000 - CHALLENGE_EXPIRY_MARGIN_SECONDS * 1000);
}

/**
 * Runs the ask path for one payment at a Gatekeeper shop. Never throws.
 *  - Reason other than `over_payment_limit` or `over_daily_limit`: `gatekeeper_requires_mandate`, nothing is asked.
 *  - Owner settings missing or invalid: the config code. Under 20 s left before the capped deadline:
 *    `challenge_too_short`. Neither asks the Owner or starts a cooldown.
 *  - Burst pause or cooldown for this payment hash: `owner_paused` or `retry_cooldown`.
 *  - Purpose that does not build (for example over 256 characters): `purpose_too_long`, never cut.
 *  - Owner approves: `{ ok: true, evidence }`. Any other answer: the Guard's code; a code in COOLDOWN_CODES starts the cooldown.
 */
export async function requestGatekeeperApproval(
  ctx: GatekeeperApprovalContext,
  request: GatekeeperApprovalRequest,
): Promise<GatekeeperApprovalOutcome> {
  let challengeId = '';
  try {
    if (!isApprovableReason(request.reason)) return refuse('gatekeeper_requires_mandate');
    const { clock, fs } = ctx.deps;
    const available = askAvailability(ctx.config);
    if (!available.ok) return refuse(available.code);
    const deadlineAt = gatekeeperDeadline(ctx.deadlineAt, request.challenge.exp);
    if (!Number.isFinite(deadlineAt) || deadlineAt - clock.now() < MIN_ASK_SECONDS * 1000) {
      return refuse('challenge_too_short');
    }
    const hash = paymentHash(request.origin, request.requirement);
    const cooldownMs = ctx.config.base.retryCooldownSeconds * 1000;
    const records = await loadDenials(fs, ctx.storeDir);
    const checkedAt = clock.now();
    if (isPaused(records, checkedAt, cooldownMs, ctx.config.base.denialBurst)) return refuse('owner_paused');
    if (isCoolingDown(records, hash, checkedAt, cooldownMs)) return refuse('retry_cooldown');
    const purpose = buildGatekeeperPurpose({
      origin: request.origin,
      payTo: request.requirement.payTo,
      amount: request.requirement.amount,
      asset: request.requirement.asset,
      network: request.requirement.network,
      reason: request.reason,
      nonce: request.challenge.nonce,
    });
    if (!purpose.ok) return refuse(purpose.error === 'purpose_too_long' ? 'purpose_too_long' : 'internal_error');
    const asked = await askOwner(ctx.deps, available.owner, ctx.binding, {
      purpose: purpose.value,
      deadlineAt,
      onChallengeId: (id) => {
        challengeId = id;
      },
    });
    challengeId = asked.challengeId.length > 0 ? asked.challengeId : challengeId;
    if (asked.outcome.exit === 2) {
      if (COOLDOWN_CODES.includes(asked.outcome.code)) {
        await recordDenial(fs, ctx.storeDir, hash, clock.now(), cooldownMs);
      }
      return refuse(payCodeFromDeny(asked.outcome.code), challengeId);
    }
    if (ctx.isClosed?.() === true) return refuse('timeout', challengeId);
    if (asked.evidence === undefined) return refuse('internal_error', challengeId);
    return { ok: true, challengeId, evidence: asked.evidence };
  } catch {
    return refuse('internal_error', challengeId);
  }
}
