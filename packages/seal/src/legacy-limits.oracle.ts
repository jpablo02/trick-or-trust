// TEST-ONLY ORACLE. Imported by tests only, never by production code.
// A verbatim copy of the pre-change (before agent-payments) non-payment limit logic:
// `authorize` from limits.ts and the limit validation and recording rules from mandate.ts.
// Property 10 (Preservation) compares the live implementation with it.
import { fail } from './reasons.js';
import type { Result } from './types.js';
import { isBoundedString, isInstant as isNonNegativeInstant, isIntegerInRange } from './validate.js';

/** The limits shape as it was before payment mandates existed. */
export interface LegacyLimits {
  action: string;
  counterparty: string;
  maxDurationMinutes: number;
  notBefore: number;
  notAfter: number;
}

const MS_PER_MINUTE = 60_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isInstant(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function legacyAuthorize(request: unknown, limits: unknown): Result<LegacyLimits> {
  if (!isRecord(request) || !isRecord(limits)) return fail('invalid_input');
  const { action, counterparty, start, durationMinutes } = request;
  const {
    action: allowedAction,
    counterparty: allowedCounterparty,
    maxDurationMinutes,
    notBefore,
    notAfter,
  } = limits;
  if (
    typeof action !== 'string' ||
    typeof counterparty !== 'string' ||
    !isInstant(start) ||
    !isFiniteNumber(durationMinutes) ||
    typeof allowedAction !== 'string' ||
    typeof allowedCounterparty !== 'string' ||
    !isFiniteNumber(maxDurationMinutes) ||
    !isInstant(notBefore) ||
    !isInstant(notAfter) ||
    notBefore > notAfter
  ) {
    return fail('invalid_input');
  }
  if (action !== allowedAction) return fail('action_not_allowed');
  if (counterparty !== allowedCounterparty) return fail('counterparty_not_allowed');
  if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > maxDurationMinutes) {
    return fail('duration_exceeded');
  }
  const end = start + durationMinutes * MS_PER_MINUTE;
  if (!Number.isFinite(end) || start < notBefore || end > notAfter) {
    return fail('outside_date_range');
  }
  return {
    ok: true,
    value: {
      action: allowedAction,
      counterparty: allowedCounterparty,
      maxDurationMinutes,
      notBefore,
      notAfter,
    },
  };
}

/** `limitsAreValid` of mandate.ts before the change (issueMandate answers `invalid_limits` when false). */
export function legacyLimitsAreValid(limits: unknown): limits is LegacyLimits {
  return (
    isRecord(limits) &&
    isBoundedString(limits['action'], 1, 256) &&
    isBoundedString(limits['counterparty'], 1, 256) &&
    isIntegerInRange(limits['maxDurationMinutes'], 1, 1440) &&
    isNonNegativeInstant(limits['notBefore']) &&
    isNonNegativeInstant(limits['notAfter']) &&
    limits['notAfter'] > limits['notBefore']
  );
}

/** The limits issueMandate recorded before the change: an explicit allow-list of five fields. */
export function legacyRecorded(limits: LegacyLimits): LegacyLimits {
  return {
    action: limits.action,
    counterparty: limits.counterparty,
    maxDurationMinutes: limits.maxDurationMinutes,
    notBefore: limits.notBefore,
    notAfter: limits.notAfter,
  };
}
