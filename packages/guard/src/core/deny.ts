import type { FailureReason } from '@trick-or-trust/seal';
import { REDACTED_MARKER } from '../wire/purpose-inspect.js';

/** Every reason the Guard can deny an action. Closed: adding a code requires a catalog entry. */
export const DENY_CODES = [
  'args_invalid',
  'policy_invalid',
  'env_file_in_repo',
  'env_file_invalid',
  'workspace_invalid',
  'key_store_unreadable',
  'key_store_off_limits',
  'revocation_unreadable',
  'binding_invalid',
  'binding_missing',
  'binding_unverifiable',
  'owner_no_answer',
  'relay_bad_answer',
  'relay_unreachable',
  'relay_unavailable',
  'relay_rejected',
  'notify_failed',
  'config_missing',
  'config_invalid',
  'relay_origin_insecure',
  'time_budget',
  'log_unavailable',
  'internal_error',
  'internal_timeout',
  'input_timeout',
  'input_invalid',
  'signature_mismatch',
  'response_expired',
  'response_mismatch',
  'response_rejected',
  'retry_cooldown',
  'owner_declined',
  'owner_paused',
] as const;

export type DenyCode = (typeof DENY_CODES)[number];

/** Maximum length of a Deny_Reason (Requirements 11.4, 19.4). */
export const DENY_REASON_MAX_LENGTH = 160;

/** Tells the agent not to retry; every deny reason contains it. */
export const RETRY_HINT = 'Do not retry on your own';
const NO_RETRY = RETRY_HINT + '; ask your owner first.';

interface CatalogEntry {
  readonly plain: string;
  /** Used when names are given. `{names}` is replaced by the sanitized, comma-separated list. */
  readonly named?: string;
}

const CATALOG: Readonly<Record<DenyCode, CatalogEntry>> = {
  args_invalid: {
    plain: 'Denied: the guard command has an unknown option. Fix the hook command. ' + NO_RETRY,
  },
  policy_invalid: {
    plain: 'Denied: the guard policy file is unreadable or invalid. Fix or remove it. ' + NO_RETRY,
  },
  env_file_in_repo: {
    plain: 'Denied: the guard settings file sits inside a Git project. Move it outside the repository. ' + NO_RETRY,
  },
  env_file_invalid: {
    plain: 'Denied: the guard settings file is unreadable or has a bad line. Fix the file. ' + NO_RETRY,
  },
  workspace_invalid: {
    plain: 'Denied: the workspace folder setting is not an existing absolute folder. Fix it. ' + NO_RETRY,
  },
  key_store_unreadable: {
    plain: 'Denied: the agent key store could not be read. Run the agent init step. ' + NO_RETRY,
  },
  key_store_off_limits: {
    plain: 'Denied: the agent key store is off limits to agent tools, and this call reaches it. ' + NO_RETRY,
  },
  revocation_unreadable: {
    plain: 'Denied: the revocation list could not be read. Fix the list file. ' + NO_RETRY,
  },
  binding_invalid: {
    plain: 'Denied: this agent has no valid binding to its owner. Bind the agent again. ' + NO_RETRY,
  },
  binding_missing: {
    plain: 'Denied: this agent is not bound to an owner yet. Bind the agent first. ' + NO_RETRY,
  },
  binding_unverifiable: {
    plain: 'Denied: the binding could not be verified. Bind the agent again. ' + NO_RETRY,
  },
  owner_no_answer: {
    plain: 'Denied: the owner did not answer in time, so no ghost let this action through. ' + NO_RETRY,
  },
  relay_bad_answer: {
    plain: 'Denied: the relay sent an answer the guard cannot trust. ' + NO_RETRY,
  },
  relay_unreachable: {
    plain: 'Denied: the relay could not be reached while waiting for the owner. ' + NO_RETRY,
  },
  relay_unavailable: {
    plain: 'Denied: the relay could not be reached to send the request. ' + NO_RETRY,
  },
  relay_rejected: {
    plain: 'Denied: the relay rejected the approval request. ' + NO_RETRY,
  },
  notify_failed: {
    plain: 'Denied: the owner could not be notified on Telegram. ' + NO_RETRY,
  },
  config_missing: {
    plain: 'Denied: guard settings are missing or invalid. Fix the settings file. ' + NO_RETRY,
    named: 'Denied: guard settings are missing or invalid: {names}. Fix the settings file. ' + NO_RETRY,
  },
  config_invalid: {
    plain: 'Denied: a guard setting is invalid. Fix the settings file. ' + NO_RETRY,
    named: 'Denied: invalid guard settings: {names}. Fix the settings file. ' + NO_RETRY,
  },
  relay_origin_insecure: {
    plain: 'Denied: the relay origin must use https. Fix the relay setting. ' + NO_RETRY,
  },
  time_budget: {
    plain: 'Denied: too little time is left to ask the owner. ' + NO_RETRY,
  },
  log_unavailable: {
    plain: 'Denied: the guard log could not be written, so nothing was allowed. ' + NO_RETRY,
  },
  internal_error: {
    plain: 'Denied: an internal error occurred in the guard. ' + NO_RETRY,
  },
  internal_timeout: {
    plain: 'Denied: the guard ran out of time. ' + NO_RETRY,
  },
  input_timeout: {
    plain: 'Denied: the hook input did not arrive in time. ' + NO_RETRY,
  },
  input_invalid: {
    plain: 'Denied: the hook input is empty, too large or invalid. ' + NO_RETRY,
    named: 'Denied: the hook input has an invalid field: {names}. ' + NO_RETRY,
  },
  signature_mismatch: {
    plain: 'Denied: the signature does not match the owner key, so this looks like a mask. ' + NO_RETRY,
  },
  response_expired: {
    plain: 'Denied: the approval expired before it arrived. ' + NO_RETRY,
  },
  response_mismatch: {
    plain: 'Denied: the response is not for this request. ' + NO_RETRY,
  },
  response_rejected: {
    plain: 'Denied: the approval response was rejected by the checks. ' + NO_RETRY,
  },
  retry_cooldown: {
    plain: 'Denied again: your owner did not approve this exact action a few minutes ago. ' + NO_RETRY,
  },
  owner_declined: {
    plain: 'Denied: your owner pressed Deny, so no ghost let this action through. ' + NO_RETRY,
  },
  owner_paused: {
    plain: 'Denied: your owner declined several requests in a row, so new requests are paused for a few minutes. ' + NO_RETRY,
  },
};

const MAX_NAMES = 8;
const MAX_NAME_LENGTH = 40;
const NAME_PATTERN = /[^A-Za-z0-9_.-]/g;

/** Exception class names such as `TypeError` (also when followed by `.` or `-`). */
const EXCEPTION_NAME = /(Error|Exception)(?![A-Za-z0-9_])/;
/** A dot followed by an extension (`foo.ts`), as in file names and dotted paths. */
const FILE_LIKE = /\.[A-Za-z0-9]/;
/** Only dots and dashes, no real name. */
const PUNCTUATION_ONLY = /^[.-]+$/;
const PATH_SEPARATOR = /[\\/]/;

function isSafeName(raw: string, clean: string): boolean {
  if (clean.length === 0) return false;
  if (PATH_SEPARATOR.test(raw)) return false;
  if (PUNCTUATION_ONLY.test(clean)) return false;
  if (FILE_LIKE.test(clean)) return false;
  if (EXCEPTION_NAME.test(clean)) return false;
  return true;
}

function sanitizeNames(names: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of names) {
    if (typeof raw !== 'string') continue;
    const clean = raw.replace(NAME_PATTERN, '').slice(0, MAX_NAME_LENGTH);
    if (isSafeName(raw, clean) && !out.includes(clean)) out.push(clean);
    if (out.length === MAX_NAMES) break;
  }
  return out;
}

/**
 * Returns the Deny_Reason for a code: one plain sentence of at most 160 characters from a fixed
 * catalog. `names` (variable or field names) are only used by codes that name them; they are
 * reduced to a safe character set and dropped when they would not fit.
 */
export function denyReason(code: DenyCode, names?: readonly string[]): string {
  const entry = CATALOG[code] ?? CATALOG.internal_error;
  if (entry.named !== undefined && names !== undefined) {
    const clean = sanitizeNames(names);
    for (let count = clean.length; count > 0; count -= 1) {
      const text = entry.named.replace('{names}', clean.slice(0, count).join(', '));
      if (text.length <= DENY_REASON_MAX_LENGTH) return text;
    }
  }
  return entry.plain;
}

/** Overrides for a Challenge_Response check (Requirements 11.4, 12.8). Any other reason is `response_rejected`. */
const RESPONSE_OVERRIDES: Partial<Record<FailureReason, DenyCode>> = {
  invalid_signature: 'signature_mismatch',
  expired: 'response_expired',
  nonce_mismatch: 'response_mismatch',
  challenge_mismatch: 'response_mismatch',
  nonce_reused: 'response_mismatch',
  audience_mismatch: 'response_mismatch',
  verification_error: 'internal_error',
  // Payment limit failures (agent-payments): the response is rejected by the checks.
  amount_exceeded: 'response_rejected',
  network_not_allowed: 'response_rejected',
  asset_not_allowed: 'response_rejected',
  payer_not_allowed: 'response_rejected',
  daily_limit_exceeded: 'response_rejected',
};

const BINDING_OVERRIDES: Partial<Record<FailureReason, DenyCode>> = {
  revocation_unavailable: 'revocation_unreadable',
  invalid_revocation_list: 'revocation_unreadable',
  verification_error: 'binding_unverifiable',
};

export type SealFailureContext = 'response' | 'binding';

/** Maps a Seal `FailureReason` to a `DenyCode`. Every reason maps to a code, so the result fails closed. */
export function denyCodeForSealFailure(
  reason: FailureReason,
  context: SealFailureContext = 'response',
): DenyCode {
  if (context === 'binding') return BINDING_OVERRIDES[reason] ?? 'binding_invalid';
  return RESPONSE_OVERRIDES[reason] ?? 'response_rejected';
}

export const REDACTED = REDACTED_MARKER;

/** Removes every occurrence of each non-empty secret value from `text`, longest secret first. */
export function redact(text: string, secrets: readonly string[]): string {
  const ordered = secrets
    .filter((s): s is string => typeof s === 'string' && s.length > 0)
    .sort((a, b) => b.length - a.length);
  let out = text;
  for (const secret of ordered) out = out.split(secret).join(REDACTED);
  return out;
}
