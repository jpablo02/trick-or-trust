// The pre-signature decision (Requirement 9; design, "Decision algorithm"). Pure: effects (files, clock,
// credential verification) happen before it. No text from the agent or the seller's prose enters it.
import {
  authorize,
  canonicalOrigin,
  checkDailyLimit,
  spentInWindow,
  type SpendEntry,
} from '@trick-or-trust/seal';
import type { PaymentPurposeReason } from '@trick-or-trust/guard/wire';
import type { PayErrorCode } from './errors.js';
import { parseRequirement, type PaymentRequirement } from './requirement.js';
import { selectMandate, type VerifiedMandate } from './select.js';

export type AskReason = PaymentPurposeReason;

export interface DecideInput {
  /** The one requirement the x402 client selected, as received: strings from the seller's 402. */
  readonly requirement: unknown;
  /** Counterparty_Key: the canonical origin of the URL the agent asked for. */
  readonly origin: string;
  /** Epoch milliseconds from the injected clock. */
  readonly now: number;
  /** The Payer_Address derived from the Pay_Key. */
  readonly payerAddress: string;
  readonly candidates: readonly VerifiedMandate[];
  readonly ledgerEntries: readonly SpendEntry[];
}

export type Decision =
  | {
      readonly kind: 'allow';
      readonly requirement: PaymentRequirement;
      readonly mandate: VerifiedMandate;
      /** Window total including this payment. */
      readonly spentAfter: number;
    }
  | {
      readonly kind: 'ask';
      readonly requirement: PaymentRequirement;
      readonly reason: AskReason;
      /** The mandate a limit was hit on. `undefined` for `no_mandate`; the ledger entry then has no mandate id. */
      readonly mandate: VerifiedMandate | undefined;
    }
  | { readonly kind: 'deny'; readonly code: PayErrorCode };

const deny = (code: PayErrorCode): Decision => ({ kind: 'deny', code });
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/**
 * 1. Requirement outside the allow-list (scheme, network, asset, amount, payTo): deny, never ask.
 * 2. No mandate for the origin: ask `no_mandate`.
 * 3. `authorize` against the mandate: payer mismatch denies; amount over the limit asks `over_payment_limit`;
 *    outside the dates asks `no_mandate`; any other failure denies.
 * 4. Rolling 24 hour total: a failure to compute it denies; over the daily limit asks `over_daily_limit`.
 * 5. Otherwise allow. Never throws; any unexpected value denies.
 */
export function decidePayment(input: DecideInput): Decision {
  try {
    const parsed = parseRequirement(input.requirement);
    if (!parsed.ok) return deny(parsed.code);
    const requirement = parsed.value;

    const { origin, now, payerAddress } = input;
    const canonical = typeof origin === 'string' ? canonicalOrigin(origin) : undefined;
    if (canonical === undefined || !canonical.ok || canonical.value !== origin) return deny('url_invalid');
    if (typeof now !== 'number' || !Number.isSafeInteger(now)) return deny('internal_error');
    if (typeof payerAddress !== 'string' || !ADDRESS.test(payerAddress)) return deny('payer_mismatch');

    const mandate = selectMandate(input.candidates, origin);
    if (mandate === undefined) return { kind: 'ask', requirement, reason: 'no_mandate', mandate: undefined };

    const allowed = authorize(
      {
        action: mandate.limits.action,
        counterparty: origin,
        start: now,
        payment: { network: requirement.network, asset: requirement.asset, amount: requirement.amount, payer: payerAddress },
      },
      mandate.limits,
    );
    if (!allowed.ok) {
      if (allowed.reason === 'payer_not_allowed') return deny('payer_mismatch');
      if (allowed.reason === 'amount_exceeded') return { kind: 'ask', requirement, reason: 'over_payment_limit', mandate };
      if (allowed.reason === 'outside_date_range') return { kind: 'ask', requirement, reason: 'no_mandate', mandate: undefined };
      return deny('internal_error');
    }

    const spent = spentInWindow(input.ledgerEntries, now, mandate.id);
    if (!spent.ok) return deny('ledger_unreadable');
    const daily = checkDailyLimit({
      spent: spent.value,
      amount: requirement.amount,
      maxAmountPerDay: mandate.limits.maxAmountPerDay,
    });
    if (!daily.ok) {
      return daily.reason === 'daily_limit_exceeded'
        ? { kind: 'ask', requirement, reason: 'over_daily_limit', mandate }
        : deny('internal_error');
    }
    return { kind: 'allow', requirement, mandate, spentAfter: spent.value + requirement.amount };
  } catch {
    return deny('internal_error');
  }
}
