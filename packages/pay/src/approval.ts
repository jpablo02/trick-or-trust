// The ask path (Requirement 11; design, "Decision algorithm"). The same Owner flow as the Guard: `askOwner` creates the
// Challenge, posts it, tells the Owner, waits, and verifies the answer with the Seal against the Challenge, the binding's
// owner key and a fresh nonce store. This module adds what is specific to a payment:
//   1. the Guard's pause and cooldown, keyed by the payment hash, checked before the Owner is asked;
//   2. the purpose, built from the checked facts only;
//   3. a denied approval is recorded with the Guard's COOLDOWN_CODES (same file, same settings);
//   4. an approval is consumed by this one payment: one ledger entry, no mandate change, no cached answer.
import {
  askOwner,
  COOLDOWN_CODES,
  isCoolingDown,
  isPaused,
  loadDenials,
  recordDenial,
  type LoadedBinding,
} from '@trick-or-trust/guard';
import { askAvailability, type PayConfig } from './config.js';
import type { AskReason } from './decide.js';
import type { PayDeps } from './deps.js';
import { payCodeFromDeny, type PayErrorCode } from './errors.js';
import { appendSpend, type LedgerDeps } from './ledger.js';
import { buildPayPurpose, paymentHash } from './purpose.js';
import type { PaymentRequirement } from './requirement.js';

/** What the ask path needs. `deadlineAt` is the instant (epoch ms) the whole payment must be over. */
export interface ApprovalContext {
  readonly deps: Pick<PayDeps, 'clock' | 'net' | 'fs'>;
  readonly config: PayConfig;
  readonly binding: LoadedBinding;
  readonly storeDir: string;
  readonly ledger: LedgerDeps;
  readonly deadlineAt: number;
  /** True once the tool gave up on this payment (deadline). An approval that arrives later is dropped, not recorded. */
  readonly isClosed?: () => boolean;
}

/** The facts of the payment to approve, from `decidePayment` (`kind: 'ask'`). */
export interface ApprovalRequest {
  readonly origin: string;
  readonly requirement: PaymentRequirement;
  readonly reason: AskReason;
  /** The mandate a limit was hit on; `undefined` records the approval with no mandate id. */
  readonly mandateId: string | undefined;
}

export type ApprovalOutcome =
  | { readonly ok: true; readonly challengeId: string }
  | { readonly ok: false; readonly code: PayErrorCode; readonly challengeId: string };

const refuse = (code: PayErrorCode, challengeId = ''): ApprovalOutcome => ({ ok: false, code, challengeId });

/**
 * Runs the ask path for one payment and returns its verdict. Never throws.
 *  - Owner settings missing or invalid, or under 20 s left: denied, nothing is asked, no cooldown starts.
 *  - Burst pause or cooldown active for this payment hash: `owner_paused` or `retry_cooldown`, nothing is asked.
 *  - Purpose over 256 characters: `purpose_too_long`.
 *  - Owner approves: one entry is appended to the Spend_Ledger (`mandateId` or null). If that fails the payment is
 *    denied with the ledger code (the approval is spent, a new one is needed). Nothing else is written.
 *  - Any other answer: denied with the Guard's code for it; a code in COOLDOWN_CODES starts the cooldown.
 */
export async function requestApproval(ctx: ApprovalContext, request: ApprovalRequest): Promise<ApprovalOutcome> {
  let challengeId = '';
  try {
    const { clock, fs } = ctx.deps;
    const available = askAvailability(ctx.config);
    if (!available.ok) return refuse(available.code);
    const hash = paymentHash(request.origin, request.requirement);
    const cooldownMs = ctx.config.base.retryCooldownSeconds * 1000;
    const records = await loadDenials(fs, ctx.storeDir);
    const checkedAt = clock.now();
    if (isPaused(records, checkedAt, cooldownMs, ctx.config.base.denialBurst)) return refuse('owner_paused');
    if (isCoolingDown(records, hash, checkedAt, cooldownMs)) return refuse('retry_cooldown');
    const purpose = buildPayPurpose({ origin: request.origin, requirement: request.requirement, reason: request.reason });
    if (!purpose.ok) return refuse(purpose.code);
    const asked = await askOwner(ctx.deps, available.owner, ctx.binding, {
      purpose: purpose.value,
      deadlineAt: ctx.deadlineAt,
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
    const recorded = await appendSpend(ctx.ledger, request.requirement.amount, request.mandateId ?? null);
    if (!recorded.ok) return refuse(recorded.code, challengeId);
    return { ok: true, challengeId };
  } catch {
    return refuse('internal_error', challengeId);
  }
}
