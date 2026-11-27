import { FAILURE_REASONS } from '@trick-or-trust/seal';
import type { FailureReason } from '@trick-or-trust/seal';

/** Longest message, in characters (Requirement 9.1). */
export const MAX_MESSAGE_LENGTH = 160;

/** The closed list of rejection codes (Requirement 9.1). */
export const REJECTION_CODES = [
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

export type RejectionCode = (typeof REJECTION_CODES)[number];

/** Causes that come from the Gatekeeper itself, not from a Seal failure reason. */
export const GATEKEEPER_CAUSES = [
  'no_presentation',
  'malformed_message',
  'oversized_message',
  'challenge_unknown',
  'challenge_expired',
  'challenge_used',
  'price_mismatch',
  'payload_unreadable',
  'counterparty_mismatch',
  'payer_mismatch',
  'network_not_allowed',
  'asset_not_allowed',
  'ledger_unavailable',
  'nonce_store_unavailable',
  'approval_missing_purpose',
  'approval_purpose_invalid',
  'approval_facts_mismatch',
  'approval_nonce_mismatch',
  'approval_audience_mismatch',
  'approval_signature_invalid',
  'approval_expired',
  'approval_replayed',
  'approval_malformed',
  'approval_unavailable',
  'internal_error',
] as const;

export type GatekeeperCause = (typeof GATEKEEPER_CAUSES)[number];

/** Every cause the mapping knows about. */
export type RejectionCause = FailureReason | GatekeeperCause;

export type Rejection = { readonly code: RejectionCode; readonly message: string };

/** One fixed message per code. No value from the request ever reaches a message. */
export const REJECTION_MESSAGES: Readonly<Record<RejectionCode, string>> = {
  no_letter: 'Nice costume! This agent carries no letter from its owner.',
  bad_message: 'The letter is smudged. The ghost librarian cannot read it.',
  challenge_unknown: 'That claim tag is old or was never ours. Ask the desk for a new one.',
  challenge_used: 'That claim tag was already stamped. Ask the desk for a new one.',
  bad_signature: 'A stitch in this letter does not hold.',
  wrong_key: 'Nice mask! The signature on this letter is not the agent\u2019s own.',
  expired: 'This letter has gone stale. Ask the owner for a fresh one.',
  revoked:
    'The owner took back one of this agent\u2019s papers, so the door stays shut. Ask the owner for a fresh one.',
  revocation_unavailable:
    'The ghost librarian cannot check the owner\u2019s list right now, so the door stays shut.',
  chain_broken: 'These letters do not belong together.',
  wrong_audience: 'This letter was written for another library.',
  wrong_shop: 'This letter names another shop.',
  wrong_payer: 'Nice mask! The purse is not the one named in the letter.',
  wrong_network: 'This library takes only test coins on the lab\u2019s test network.',
  wrong_asset: 'This library takes only test coins on the lab\u2019s test network.',
  price_mismatch: 'The price tag and the coin do not match.',
  payload_unreadable: 'The price tag and the coin do not match.',
  amount_exceeded: 'The letter does not stretch this far. A signed note from the owner would.',
  daily_limit_exceeded: 'The day\u2019s purse is empty. A signed note from the owner would help.',
  outside_dates: 'This letter is not valid today.',
  approval_invalid: 'The owner\u2019s note does not match this purchase.',
  store_unavailable: 'The lab\u2019s books are closed for now.',
  internal: 'Something in the lab sparked. The door stays shut.',
};

/** Seal failure reason to code. A `Record` over `FailureReason` makes a missing entry a type error. */
export const REASON_CODES: Readonly<Record<FailureReason, RejectionCode>> = {
  invalid_input: 'bad_message',
  invalid_did: 'bad_message',
  invalid_jwk: 'bad_message',
  invalid_expiry: 'bad_message',
  invalid_limits: 'bad_message',
  invalid_signature: 'bad_signature',
  untrusted_issuer: 'bad_signature',
  expired: 'expired',
  revoked: 'revoked',
  revocation_unavailable: 'revocation_unavailable',
  store_unavailable: 'store_unavailable',
  nonce_mismatch: 'challenge_unknown',
  challenge_mismatch: 'challenge_unknown',
  nonce_reused: 'challenge_used',
  key_binding_missing: 'wrong_key',
  key_binding_mismatch: 'wrong_key',
  audience_mismatch: 'wrong_audience',
  claim_not_found: 'bad_signature',
  chain_broken: 'chain_broken',
  action_not_allowed: 'chain_broken',
  counterparty_not_allowed: 'wrong_shop',
  duration_exceeded: 'outside_dates',
  outside_date_range: 'outside_dates',
  invalid_revocation_list: 'revocation_unavailable',
  invalid_identifier: 'bad_message',
  verification_error: 'internal',
  amount_exceeded: 'amount_exceeded',
  network_not_allowed: 'wrong_network',
  asset_not_allowed: 'wrong_asset',
  payer_not_allowed: 'wrong_payer',
  daily_limit_exceeded: 'daily_limit_exceeded',
  revocation_rollback: 'revocation_unavailable',
};

/** Gatekeeper cause to code. Every approval fault is `approval_invalid`. */
export const CAUSE_CODES: Readonly<Record<GatekeeperCause, RejectionCode>> = {
  no_presentation: 'no_letter',
  malformed_message: 'bad_message',
  oversized_message: 'bad_message',
  challenge_unknown: 'challenge_unknown',
  challenge_expired: 'challenge_unknown',
  challenge_used: 'challenge_used',
  price_mismatch: 'price_mismatch',
  payload_unreadable: 'payload_unreadable',
  counterparty_mismatch: 'wrong_shop',
  payer_mismatch: 'wrong_payer',
  network_not_allowed: 'wrong_network',
  asset_not_allowed: 'wrong_asset',
  ledger_unavailable: 'store_unavailable',
  nonce_store_unavailable: 'store_unavailable',
  approval_missing_purpose: 'approval_invalid',
  approval_purpose_invalid: 'approval_invalid',
  approval_facts_mismatch: 'approval_invalid',
  approval_nonce_mismatch: 'approval_invalid',
  approval_audience_mismatch: 'approval_invalid',
  approval_signature_invalid: 'approval_invalid',
  approval_expired: 'approval_invalid',
  approval_replayed: 'approval_invalid',
  approval_malformed: 'approval_invalid',
  approval_unavailable: 'approval_invalid',
  internal_error: 'internal',
};

const FAILURE_REASON_SET: ReadonlySet<string> = new Set(FAILURE_REASONS);
const CAUSE_SET: ReadonlySet<string> = new Set(GATEKEEPER_CAUSES);

const own = (table: object, key: string): boolean => Object.prototype.hasOwnProperty.call(table, key);

/** True when `value` is one of the codes of the closed list. */
export function isRejectionCode(value: unknown): value is RejectionCode {
  return typeof value === 'string' && own(REJECTION_MESSAGES, value);
}

/** The rejection for a code. */
export function rejectionForCode(code: RejectionCode): Rejection {
  return { code, message: REJECTION_MESSAGES[code] };
}

/**
 * Total mapping: any value, known or not, gives a rejection from the closed list.
 * A Gatekeeper cause wins when a name exists in both lists, so `challenge_unknown`
 * style names keep the Gatekeeper meaning. Anything unknown is `internal` (fail closed).
 */
export function rejectionFor(cause: unknown): Rejection {
  if (typeof cause === 'string') {
    if (CAUSE_SET.has(cause)) return rejectionForCode(CAUSE_CODES[cause as GatekeeperCause]);
    if (FAILURE_REASON_SET.has(cause)) return rejectionForCode(REASON_CODES[cause as FailureReason]);
  }
  return rejectionForCode('internal');
}

/** The "no letter" rejection (Requirement 9.3). */
export const NO_LETTER: Rejection = rejectionForCode('no_letter');

// ---- banned content (Requirements 9.4, 9.5, 9.8) ----

/** Occult wording and the look of forbidden characters. Case-insensitive; matched at a word start. */
export const BANNED_PATTERNS: readonly { readonly name: string; readonly re: RegExp }[] = [
  { name: 'pact', re: /\bpacts?\b/i },
  { name: 'possess', re: /\bpossess(?:ed|es|ing|ion)\b/i },
  { name: 'summon', re: /\bsummon/i },
  { name: 'witch', re: /\bwitch/i },
  { name: 'curse', re: /\bcurs(?:e|ed|es|ing)\b/i },
  { name: 'ritual', re: /\britual/i },
  { name: 'occult', re: /\boccult/i },
  { name: 'demon', re: /\bdemon/i },
  { name: 'satan', re: /\bsatan/i },
  { name: 'devil', re: /\bdevil/i },
  { name: 'sorcer', re: /\bsorcer/i },
  { name: 'hex', re: /\bhex(?:es|ed|ing)?\b/i },
  { name: 'seance', re: /\bs[eé]ances?\b/i },
  { name: 'necromancy', re: /\bnecromanc/i },
  { name: 'voodoo', re: /\bvoodoo/i },
  { name: 'exorcism', re: /\bexorci/i },
  { name: 'kiro ghost', re: /\bkiro\W{0,3}s?\W{0,3}(?:ghost|mascot)/i },
  { name: 'ghost mascot', re: /\bghost\s+mascot/i },
  { name: 'green skin', re: /\bgreen[\s-]+skin/i },
  { name: 'flat head', re: /\bflat[\s-]*head/i },
  { name: 'neck bolts', re: /\bneck[\s-]*bolts?\b/i },
  { name: 'universal monster', re: /\buniversal\s+(?:studios\s+)?(?:frankenstein|monster)/i },
];

/** Names of the banned patterns found in `text`. Empty when the text is clean. */
export function bannedTermsIn(text: string): string[] {
  return BANNED_PATTERNS.filter((p) => p.re.test(text)).map((p) => p.name);
}

/** Characters a message may not hold: controls, angle brackets, quotes, backticks, braces and backslashes. */
// eslint-disable-next-line no-control-regex
export const FORBIDDEN_MESSAGE_CHARS = /[\u0000-\u001f\u007f<>"`{}\\]/;
