// The Challenge `purpose` of a payment approval (Requirements 11.2, 11.3) and the payment hash of the retry cooldown.
// Both come from the checked requirement and the origin of the URL the agent asked for. No text of the agent and
// no field of the seller beyond the five validated payment facts enters either of them.
import { createHash } from 'node:crypto';
import { canonicalJson } from '@trick-or-trust/guard';
import { buildPaymentPurpose } from '@trick-or-trust/guard/wire';
import type { AskReason } from './decide.js';
import type { PaymentRequirement } from './requirement.js';

export type PurposeResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly code: 'purpose_too_long' | 'internal_error' };

/**
 * `ttt-pay/1 s=<origin> p=<payTo> a=<amount> t=<asset> n=<network> r=<reason>` through the Guard's wire builder.
 * A text over 256 characters is `purpose_too_long`; no field is cut. The purpose is not passed through the secret
 * redaction on purpose: it holds only validated payment facts, and redacting a short chat id would rewrite an amount.
 */
export function buildPayPurpose(input: { readonly origin: string; readonly requirement: PaymentRequirement; readonly reason: AskReason }): PurposeResult {
  try {
    const { origin, requirement, reason } = input;
    const built = buildPaymentPurpose({
      origin,
      payTo: requirement.payTo,
      amount: requirement.amount,
      asset: requirement.asset,
      network: requirement.network,
      reason,
    });
    if (built.ok) return { ok: true, value: built.value };
    return { ok: false, code: built.error === 'purpose_too_long' ? 'purpose_too_long' : 'internal_error' };
  } catch {
    return { ok: false, code: 'internal_error' };
  }
}

/**
 * Lowercase hex SHA-256 of `canonicalJson({ tool: 'pay_x402', origin, payTo, amount, asset, network })`. It is the
 * key of the Guard's retry cooldown and burst pause for this payment. `payTo` and `asset` are lowercased first, so a
 * seller cannot dodge the cooldown by changing the letter case of an address.
 */
export function paymentHash(origin: string, requirement: PaymentRequirement): string {
  const text = canonicalJson({
    tool: 'pay_x402',
    origin,
    payTo: requirement.payTo.toLowerCase(),
    amount: requirement.amount,
    asset: requirement.asset.toLowerCase(),
    network: requirement.network,
  });
  return createHash('sha256').update(text).digest('hex');
}
