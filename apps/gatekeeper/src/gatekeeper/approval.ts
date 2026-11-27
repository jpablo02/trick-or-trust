/**
 * Library_Approval check (Requirement 22.8 to 22.14, design pipeline steps 8 to 10).
 *
 * Runs only for a chain that `verifyChainParts` accepted and whose only fault is the amount over
 * `maxAmountPerPayment` or the daily total. Plain code, no clock of its own, no LLM.
 *
 * Order, stopping at the first failure:
 *   1. the other limits pass with the amount clamped to `maxAmountPerPayment` (Seal `authorize`);
 *   2. the purpose parses as `ttt-pay/2`;
 *   3. its facts equal this request exactly;
 *   4. `k` equals the reserved Library_Nonce;
 *   5. the Challenge audience is the agent DID of the verified binding;
 *   6. the Seal `verifyChallengeResponse` on a Challenge the Gatekeeper rebuilds with the expiry of its
 *      own Library_Nonce. No expiry sent by the agent is ever read. The approval's own nonce is consumed
 *      by that call, and only after every other check of the Seal passed.
 *
 * The caller commits the Library_Nonce and records `value.amount` in the daily ledger afterwards.
 */
import { authorize, PAYMENT_ACTION, parseGatekeeperPurpose, verifyChallengeResponse } from '@trick-or-trust/seal';
import type {
  ChainParts,
  FailureReason,
  Instant,
  MandateLimits,
  NonceStore,
  PaymentMandateLimits,
} from '@trick-or-trust/seal';
import type { RejectionCause } from '../reject.js';
import type { ParsedApproval } from './message.js';

/** The purchase as the Gatekeeper matched it from the request. `amount` is in base units. */
export interface ApprovalRequest {
  readonly origin: string;
  readonly payTo: string;
  readonly amount: number;
  readonly asset: string;
  readonly network: string;
  /** The x402 payer (`authorization.from`). */
  readonly payer: string;
}

export interface ApprovalInput {
  readonly approval: ParsedApproval;
  readonly request: ApprovalRequest;
  /** The Library_Nonce reserved for this request (the one in `TTT-Chain`). */
  readonly libraryNonce: string;
  /** Expiry of that nonce in the Library's own book, epoch milliseconds. */
  readonly libraryNonceExpiresAt: Instant;
  /** Output of `verifyChainParts` for this request. */
  readonly parts: ChainParts;
}

export interface ApprovalDeps {
  readonly clock: () => Instant;
  /** The Library's store of approval nonces. */
  readonly approvalNonces: NonceStore;
}

export interface ApprovedPurchase {
  readonly mandateId: string;
  /** The full purchase amount, to record in the daily ledger. Never the clamped amount. */
  readonly amount: number;
  /** The mandate limits exactly as signed. An approval never changes them. */
  readonly limits: MandateLimits;
}

export type ApprovalResult =
  | { readonly ok: true; readonly value: ApprovedPurchase }
  | { readonly ok: false; readonly cause: RejectionCause };

const fail = (cause: RejectionCause): ApprovalResult => ({ ok: false, cause });

function isPaymentLimits(limits: MandateLimits): limits is PaymentMandateLimits {
  return limits.action === PAYMENT_ACTION && 'maxAmountPerPayment' in limits;
}

/** Maps a failure of the Seal challenge check to an approval cause. */
function sealCause(reason: FailureReason): RejectionCause {
  switch (reason) {
    case 'expired':
      return 'approval_expired';
    case 'nonce_reused':
      return 'approval_replayed';
    case 'nonce_mismatch':
      return 'approval_nonce_mismatch';
    case 'challenge_mismatch':
      return 'approval_facts_mismatch';
    case 'invalid_signature':
    case 'untrusted_issuer':
      return 'approval_signature_invalid';
    case 'invalid_input':
      return 'approval_malformed';
    default:
      return 'approval_unavailable';
  }
}

export async function checkApproval(input: ApprovalInput, deps: ApprovalDeps): Promise<ApprovalResult> {
  try {
    const { approval, request, libraryNonce, libraryNonceExpiresAt, parts } = input;
    const { limits } = parts;
    if (!isPaymentLimits(limits)) return fail('invalid_input');
    if (!Number.isSafeInteger(request.amount) || request.amount < 1) return fail('approval_malformed');

    // 1. Everything but the amount must pass. The payer, network, asset, counterparty and dates are never approvable.
    const start = deps.clock();
    const clamped = Math.min(request.amount, limits.maxAmountPerPayment);
    const allowed = authorize(
      {
        action: PAYMENT_ACTION,
        counterparty: request.origin,
        start,
        payment: { network: request.network, asset: request.asset, amount: clamped, payer: request.payer },
      },
      limits,
    );
    if (!allowed.ok) return fail(allowed.reason);

    // 2. Purpose.
    const { purpose } = approval.challenge;
    if (typeof purpose !== 'string' || purpose.length === 0) return fail('approval_missing_purpose');
    const facts = parseGatekeeperPurpose(purpose);
    if (facts === undefined) return fail('approval_purpose_invalid');

    // 3. Facts equal this request exactly.
    if (
      facts.origin !== request.origin ||
      facts.payTo !== request.payTo ||
      facts.amount !== request.amount ||
      facts.asset !== request.asset ||
      facts.network !== request.network
    ) {
      return fail('approval_facts_mismatch');
    }

    // 4. The approval names the Library_Nonce of this request.
    if (facts.nonce !== libraryNonce) return fail('approval_nonce_mismatch');

    // 5. The Owner approved for the agent of the verified binding.
    if (approval.challenge.audience !== parts.agentDid) return fail('approval_audience_mismatch');

    // 6. Signature, freshness from our own nonce, and the approval's single use.
    if (!Number.isSafeInteger(libraryNonceExpiresAt)) return fail('approval_expired');
    const checked = await verifyChallengeResponse(
      {
        response: { jws: approval.answer },
        challenge: {
          nonce: approval.challenge.nonce,
          audience: parts.agentDid,
          purpose,
          expiresAt: libraryNonceExpiresAt,
        },
        ownerKey: parts.ownerKey,
      },
      { clock: deps.clock, nonceStore: deps.approvalNonces },
    );
    if (!checked.ok) return fail(sealCause(checked.reason));

    return { ok: true, value: { mandateId: parts.mandateId, amount: request.amount, limits } };
  } catch {
    return fail('approval_unavailable');
  }
}
