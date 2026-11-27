// Error catalog of the pay tool (agent-payments design, "Data Models"). Every failure maps to a stable code and a
// fixed message that tells the agent not to retry. No message holds a key, a path, a stack or raw exception text.
// Codes that the Guard already has reuse the Guard's own reason text (`denyReason`), so both tools speak alike.
import { denyReason, RETRY_HINT, type DenyCode } from '@trick-or-trust/guard';

/** Codes that only the pay tool has. */
export const PAY_OWN_CODES = [
  'url_invalid',
  'requirements_unsupported',
  'amount_invalid',
  'payer_mismatch',
  'mandate_store_unreadable',
  'mandate_store_full',
  'ledger_unreadable',
  'ledger_busy',
  'ledger_full',
  'purpose_too_long',
  'key_unreadable',
  'fetch_failed',
  'response_too_large',
  'timeout',
  'payment_failed',
  // Gatekeeper (gatekeeper spec, Requirements 17.2, 22.7).
  'challenge_invalid',
  'challenge_audience',
  'challenge_expired',
  'challenge_too_short',
  'person_missing',
  'person_expired',
  'person_invalid',
  'revocation_unavailable',
  'gatekeeper_requires_mandate',
  'chain_unavailable',
  'gatekeeper_rejected',
] as const;
export type PayOwnCode = (typeof PAY_OWN_CODES)[number];

/** Guard deny codes the pay tool can return as they are. */
export const PAY_GUARD_CODES = [
  'binding_invalid',
  'binding_missing',
  'binding_unverifiable',
  'key_store_unreadable',
  'revocation_unreadable',
  'config_missing',
  'config_invalid',
  'relay_origin_insecure',
  'time_budget',
  'log_unavailable',
  'internal_error',
  'internal_timeout',
  'owner_no_answer',
  'relay_bad_answer',
  'relay_unreachable',
  'relay_unavailable',
  'relay_rejected',
  'notify_failed',
  'signature_mismatch',
  'response_expired',
  'response_mismatch',
  'response_rejected',
  'retry_cooldown',
  'owner_declined',
  'owner_paused',
] as const satisfies readonly DenyCode[];
export type PayGuardCode = (typeof PAY_GUARD_CODES)[number];

export type PayErrorCode = PayOwnCode | PayGuardCode;

export const PAY_ERROR_CODES: readonly PayErrorCode[] = [...PAY_OWN_CODES, ...PAY_GUARD_CODES];

const NO_RETRY = `${RETRY_HINT}; ask your owner first.`;

const OWN_MESSAGES: Readonly<Record<PayOwnCode, string>> = {
  url_invalid: `Refused: the URL is not allowed (https only, no user information, at most 2048 characters). ${NO_RETRY}`,
  requirements_unsupported: `Refused: the seller asks for a payment this tool does not make (only test USDC on Base Sepolia). ${NO_RETRY}`,
  amount_invalid: `Refused: the seller's amount is not a whole number in the allowed range. ${NO_RETRY}`,
  payer_mismatch: `Refused: the mandate is for another payer address than this agent's. ${NO_RETRY}`,
  mandate_store_unreadable: `Refused: the mandate store could not be read. ${NO_RETRY}`,
  mandate_store_full: `Refused: the mandate store is full. ${NO_RETRY}`,
  ledger_unreadable: `Refused: the spend ledger could not be read or written. ${NO_RETRY}`,
  ledger_busy: `Refused: the spend ledger is busy. ${NO_RETRY}`,
  ledger_full: `Refused: the spend ledger is full for the last 24 hours. ${NO_RETRY}`,
  purpose_too_long: `Refused: the payment details do not fit the approval request. ${NO_RETRY}`,
  key_unreadable: `Refused: the agent's payment key could not be read. ${NO_RETRY}`,
  fetch_failed: `Failed: the seller could not be reached. ${NO_RETRY}`,
  response_too_large: `Failed: the seller's answer is too large. ${NO_RETRY}`,
  timeout: `Failed: the seller did not answer in time. ${NO_RETRY}`,
  payment_failed: `Failed: the payment did not complete. ${NO_RETRY}`,
  challenge_invalid: `Refused: the shop's challenge is missing or malformed. ${NO_RETRY}`,
  challenge_audience: `Refused: the shop's challenge is for another shop. ${NO_RETRY}`,
  challenge_expired: `Refused: the shop's challenge has expired or its expiry is not acceptable. ${NO_RETRY}`,
  challenge_too_short: `Refused: the shop's challenge leaves too little time to ask the owner. ${NO_RETRY}`,
  person_missing: `Refused: this agent has no stored proof of its owner for shops that ask for it. ${NO_RETRY}`,
  person_expired: `Refused: the stored proof of the owner has expired. ${NO_RETRY}`,
  person_invalid: `Refused: the stored proof of the owner did not pass its checks. ${NO_RETRY}`,
  revocation_unavailable: `Refused: no verified revocation list is available. ${NO_RETRY}`,
  gatekeeper_requires_mandate: `Refused: this shop needs a mandate that covers this payment. ${NO_RETRY}`,
  chain_unavailable: `Refused: the agent's proof chain could not be built. ${NO_RETRY}`,
  gatekeeper_rejected: `Refused: the shop's gatekeeper rejected this agent. ${NO_RETRY}`,
};

// Pay-only wording for Guard codes whose shell-command text does not fit a payment. The pay cooldown key is the payment
// hash (shop, payee, amount, asset, network), not an "exact action".
const GUARD_MESSAGE_OVERRIDES: Partial<Record<PayGuardCode, string>> = {
  retry_cooldown: `Denied again: a payment of this amount to this shop was declined a few minutes ago. ${NO_RETRY}`,
};

const GUARD_SET: ReadonlySet<string> = new Set(PAY_GUARD_CODES);
const OWN_SET: ReadonlySet<string> = new Set(PAY_OWN_CODES);

export function isPayErrorCode(value: unknown): value is PayErrorCode {
  return typeof value === 'string' && (OWN_SET.has(value) || GUARD_SET.has(value));
}

/** Fixed message of a code. Any unknown value gives the `internal_error` text. */
export function payErrorMessage(code: PayErrorCode): string {
  if (OWN_SET.has(code)) return OWN_MESSAGES[code as PayOwnCode];
  const override = GUARD_MESSAGE_OVERRIDES[code as PayGuardCode];
  if (override !== undefined) return override;
  return denyReason(GUARD_SET.has(code) ? (code as PayGuardCode) : 'internal_error');
}

/** Maps any Guard deny code to a pay code; a code the pay tool does not return becomes `internal_error`. */
export function payCodeFromDeny(code: DenyCode): PayErrorCode {
  return GUARD_SET.has(code) ? (code as PayGuardCode) : 'internal_error';
}

/** The shape the MCP tool returns on failure (`isError` is set by the server). */
export interface PayError {
  readonly ok: false;
  readonly code: PayErrorCode;
  readonly message: string;
  /** Only on `gatekeeper_rejected`: the Gatekeeper's code, when it is in the closed list. */
  readonly rejection?: string;
  /** Only on `gatekeeper_rejected`: the shop's answer as untrusted, bounded text (`sanitizeBody`). */
  readonly body?: string;
}

export function payError(code: PayErrorCode): PayError {
  const known = isPayErrorCode(code) ? code : 'internal_error';
  return { ok: false, code: known, message: payErrorMessage(known) };
}
