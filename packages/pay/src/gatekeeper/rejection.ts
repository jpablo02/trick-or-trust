// What the pay tool reads from a Gatekeeper's rejection (gatekeeper spec, Requirement 17.9). Only the `TTT-Rejection`
// header, and only when its value is in the closed list of Requirement 9.1. The apps never import each other, so the
// list is copied from `apps/gatekeeper/src/reject.ts`. The Library's message text is untrusted and never read here.

/** The closed list of rejection codes (gatekeeper Requirement 9.1). */
export const GATEKEEPER_REJECTION_CODES = [
  'no_letter',
  'bad_message',
  'challenge_unknown',
  'challenge_used',
  'bad_signature',
  'wrong_key',
  'expired',
  'revoked',
  'revocation_unavailable',
  'chain_broken',
  'wrong_audience',
  'wrong_shop',
  'wrong_payer',
  'wrong_network',
  'wrong_asset',
  'price_mismatch',
  'payload_unreadable',
  'amount_exceeded',
  'daily_limit_exceeded',
  'outside_dates',
  'approval_invalid',
  'store_unavailable',
  'internal',
] as const;

export type GatekeeperRejectionCode = (typeof GATEKEEPER_REJECTION_CODES)[number];

const CLOSED: ReadonlySet<string> = new Set(GATEKEEPER_REJECTION_CODES);

/** The code when `value` is exactly a member of the closed list, else `undefined`. Total. */
export function rejectionCodeOf(value: unknown): GatekeeperRejectionCode | undefined {
  return typeof value === 'string' && CLOSED.has(value) ? (value as GatekeeperRejectionCode) : undefined;
}
