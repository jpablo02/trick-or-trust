import { validateMandateLimits } from './payment.js';
import { fail } from './reasons.js';
import { PAYMENT_ACTION, PAYMENT_ASSET, PAYMENT_NETWORK } from './types.js';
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
 * Limits whose action is PAYMENT_ACTION go to uthorizePayment; every other limits object takes the path below.
 */
export function authorize(request: unknown, limits: unknown): Result<MandateLimits> {
  if (isRecord(limits) && limits['action'] === PAYMENT_ACTION) return authorizePayment(request, limits);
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

function asciiLower(text: string): string {
  return text.replace(/[A-Z]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 32));
}

/**
 * Authorization of a payment request against payment mandate limits. Never throws.
 * Precedence of failures: invalid_input, action_not_allowed, counterparty_not_allowed,
 * network_not_allowed, asset_not_allowed, payer_not_allowed, amount_exceeded, outside_date_range.
 */
function authorizePayment(request: unknown, limits: unknown): Result<MandateLimits> {
  try {
    const valid = validateMandateLimits(limits);
    if (!valid.ok || valid.value.action !== PAYMENT_ACTION || !('payerAddress' in valid.value)) {
      return fail('invalid_input');
    }
    const mandate = valid.value;
    if (!isRecord(request)) return fail('invalid_input');
    const { action, counterparty, start, payment } = request;
    if (typeof action !== 'string' || typeof counterparty !== 'string' || !isInstant(start)) {
      return fail('invalid_input');
    }
    let network = '';
    let asset = '';
    let payer = '';
    let amount = 0;
    if (action === PAYMENT_ACTION) {
      if (!isRecord(payment)) return fail('invalid_input');
      if (
        typeof payment['network'] !== 'string' ||
        typeof payment['asset'] !== 'string' ||
        typeof payment['payer'] !== 'string' ||
        typeof payment['amount'] !== 'number' ||
        !Number.isSafeInteger(payment['amount']) ||
        payment['amount'] < 1
      ) {
        return fail('invalid_input');
      }
      network = payment['network'];
      asset = payment['asset'];
      payer = payment['payer'];
      amount = payment['amount'];
    }
    if (action !== PAYMENT_ACTION) return fail('action_not_allowed');
    if (counterparty !== mandate.counterparty) return fail('counterparty_not_allowed');
    if (network !== PAYMENT_NETWORK) return fail('network_not_allowed');
    if (asciiLower(asset) !== asciiLower(PAYMENT_ASSET)) return fail('asset_not_allowed');
    if (asciiLower(payer) !== asciiLower(mandate.payerAddress)) return fail('payer_not_allowed');
    if (amount > mandate.maxAmountPerPayment) return fail('amount_exceeded');
    if (start < mandate.notBefore || start >= mandate.notAfter) return fail('outside_date_range');
    return { ok: true, value: mandate };
  } catch {
    return fail('invalid_input');
  }
}