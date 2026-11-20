import { fail } from './reasons.js';
import type { MandateLimits, Result } from './types.js';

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

/**
 * Pure authorization check of an action request against mandate limits.
 * Reads no clock and no state. Precedence of failures:
 * invalid_input, action_not_allowed, counterparty_not_allowed,
 * duration_exceeded, outside_date_range.
 */
export function authorize(request: unknown, limits: unknown): Result<MandateLimits> {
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
