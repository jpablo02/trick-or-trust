// Pure helpers for payment mandates (x402, testnet only). No clock, no I/O, no Node-only API.
// Every function is total: arbitrary input gives a Result or a value, never an exception.
import { fail } from './reasons.js';
import { MAX_PAYMENT_UNITS, PAYMENT_ACTION, SPEND_WINDOW_MS } from './types.js';
import type { MandateLimits, PaymentMandateLimits, Result } from './types.js';
import { isBoundedString, isInstant, isInteger, isIntegerInRange } from './validate.js';

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const MAX_URL_LENGTH = 2048;
const USDC_DECIMALS = 6;
const UNITS_PER_USDC = 1_000_000n;
/** Fields that only a payment mandate may carry. */
const PAYMENT_ONLY_FIELDS = ['maxAmountPerPayment', 'maxAmountPerDay', 'payerAddress'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function has(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** True if the limits carry any field reserved for payment mandates (presence, whatever the value). */
export function hasPaymentOnlyField(limits: Record<string, unknown>): boolean {
  return PAYMENT_ONLY_FIELDS.some((key) => has(limits, key));
}

// ---- canonical origin ----

/**
 * WHATWG URL origin of an http(s) URL that has no user information.
 * `https://Shop.Example:443/a?b#c` gives `https://shop.example`.
 */
export function canonicalOrigin(url: string): Result<string> {
  try {
    if (typeof url !== 'string' || url.length === 0 || url.length > MAX_URL_LENGTH) return fail('invalid_input');
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fail('invalid_input');
    if (parsed.username !== '' || parsed.password !== '') return fail('invalid_input');
    // `https://@host` parses with empty user info; the authority text still names user information.
    const authority = url.replace(/^[^:]*:[/\\]*/, '').split(/[/\\?#]/)[0] ?? '';
    if (authority.includes('@')) return fail('invalid_input');
    if (parsed.hostname === '') return fail('invalid_input');
    return { ok: true, value: parsed.origin };
  } catch {
    return fail('invalid_input');
  }
}

// ---- mandate limits ----

function validatePaymentLimits(limits: Record<string, unknown>): Result<PaymentMandateLimits> {
  const { counterparty, maxAmountPerPayment, maxAmountPerDay, payerAddress, notBefore, notAfter } = limits;
  if (has(limits, 'maxDurationMinutes')) return fail('invalid_limits');
  if (!isBoundedString(counterparty, 1, 256)) return fail('invalid_limits');
  const origin = canonicalOrigin(counterparty);
  if (!origin.ok || origin.value !== counterparty) return fail('invalid_limits');
  if (!isIntegerInRange(maxAmountPerPayment, 1, MAX_PAYMENT_UNITS)) return fail('invalid_limits');
  if (!isIntegerInRange(maxAmountPerDay, maxAmountPerPayment, MAX_PAYMENT_UNITS)) return fail('invalid_limits');
  if (typeof payerAddress !== 'string' || !ADDRESS.test(payerAddress)) return fail('invalid_limits');
  if (!isInstant(notBefore) || !isInstant(notAfter) || notAfter <= notBefore) return fail('invalid_limits');
  return {
    ok: true,
    value: {
      action: PAYMENT_ACTION,
      counterparty,
      maxAmountPerPayment,
      maxAmountPerDay,
      payerAddress,
      notBefore,
      notAfter,
    },
  };
}

function validateActionLimits(limits: Record<string, unknown>): Result<MandateLimits> {
  const { action, counterparty, maxDurationMinutes, notBefore, notAfter } = limits;
  if (hasPaymentOnlyField(limits)) return fail('invalid_limits');
  if (!isBoundedString(action, 1, 256) || !isBoundedString(counterparty, 1, 256)) return fail('invalid_limits');
  if (!isIntegerInRange(maxDurationMinutes, 1, 1440)) return fail('invalid_limits');
  if (!isInstant(notBefore) || !isInstant(notAfter) || notAfter <= notBefore) return fail('invalid_limits');
  return { ok: true, value: { action, counterparty, maxDurationMinutes, notBefore, notAfter } };
}

/**
 * Validates mandate limits of either kind and returns a copy that holds only the fields of that kind.
 * `action === PAYMENT_ACTION` selects the payment shape; any other action selects the action shape.
 * A payment mandate with `maxDurationMinutes`, and an action mandate with any payment field, are invalid.
 */
export function validateMandateLimits(limits: unknown): Result<MandateLimits> {
  try {
    if (!isRecord(limits)) return fail('invalid_limits');
    return limits['action'] === PAYMENT_ACTION ? validatePaymentLimits(limits) : validateActionLimits(limits);
  } catch {
    return fail('invalid_limits');
  }
}

/** True if `limits` is a valid payment mandate limits object. */
export function isPaymentLimits(limits: unknown): limits is PaymentMandateLimits {
  try {
    return isRecord(limits) && limits['action'] === PAYMENT_ACTION && validatePaymentLimits(limits).ok;
  } catch {
    return false;
  }
}

// ---- spend window ----

export interface SpendEntry {
  at: number;
  amount: number;
  mandateId: string | null;
}

/**
 * Sum of the amounts of entries for `mandateId` with `at > now - SPEND_WINDOW_MS`.
 * Entries in the future count. A malformed entry, or a sum that is not a safe integer,
 * gives `invalid_input` (callers deny).
 */
export function spentInWindow(entries: readonly SpendEntry[], now: number, mandateId: string): Result<number> {
  try {
    if (!Array.isArray(entries) || !isInteger(now) || typeof mandateId !== 'string') return fail('invalid_input');
    const since = now - SPEND_WINDOW_MS;
    let sum = 0n;
    for (const entry of entries as readonly unknown[]) {
      if (!isRecord(entry)) return fail('invalid_input');
      const { at, amount, mandateId: id } = entry;
      if (!isInstant(at) || !isInteger(amount) || amount < 0) return fail('invalid_input');
      if (id !== null && typeof id !== 'string') return fail('invalid_input');
      if (id === mandateId && at > since) sum += BigInt(amount);
    }
    if (sum > BigInt(Number.MAX_SAFE_INTEGER)) return fail('invalid_input');
    return { ok: true, value: Number(sum) };
  } catch {
    return fail('invalid_input');
  }
}

/**
 * Exact check of `spent + amount <= maxAmountPerDay` (BigInt inside, no overflow).
 * `remaining` is what is left of the day's limit after this payment.
 */
export function checkDailyLimit(a: {
  spent: number;
  amount: number;
  maxAmountPerDay: number;
}): Result<{ remaining: number }> {
  try {
    if (!isRecord(a)) return fail('invalid_input');
    const { spent, amount, maxAmountPerDay } = a;
    if (!isInteger(spent) || !isInteger(amount) || !isInteger(maxAmountPerDay)) return fail('invalid_input');
    if (spent < 0 || amount < 0 || maxAmountPerDay < 0) return fail('invalid_input');
    const total = BigInt(spent) + BigInt(amount);
    const max = BigInt(maxAmountPerDay);
    if (total > max) return fail('daily_limit_exceeded');
    return { ok: true, value: { remaining: Number(max - total) } };
  } catch {
    return fail('invalid_input');
  }
}

// ---- USDC amounts ----

const USDC_TEXT = /^(0|[1-9][0-9]{0,9})(?:\.([0-9]{1,6}))?$/;

/**
 * Parses a decimal USDC amount into base units with integer arithmetic only: `'0.05'` gives `50000`.
 * Accepts digits with an optional fraction of at most 6 digits. The result is a safe integer
 * in 1..MAX_PAYMENT_UNITS; anything else (signs, exponents, spaces, zero, too large) gives `undefined`.
 */
export function parseUsdc(text: string): number | undefined {
  try {
    if (typeof text !== 'string') return undefined;
    const match = USDC_TEXT.exec(text);
    if (match === null) return undefined;
    const whole = BigInt(match[1] as string);
    const fraction = BigInt((match[2] ?? '').padEnd(USDC_DECIMALS, '0') || '0');
    const units = whole * UNITS_PER_USDC + fraction;
    if (units < 1n || units > BigInt(MAX_PAYMENT_UNITS)) return undefined;
    return Number(units);
  } catch {
    return undefined;
  }
}

/**
 * Inverse of `parseUsdc`: `50000` gives `'0.05'`, `1000000000` gives `'1000'`.
 * Returns the empty string for a value that is not a non-negative safe integer.
 */
export function formatUsdc(units: number): string {
  try {
    if (!isInteger(units) || units < 0) return '';
    const value = BigInt(units);
    const whole = value / UNITS_PER_USDC;
    const fraction = (value % UNITS_PER_USDC).toString().padStart(USDC_DECIMALS, '0').replace(/0+$/, '');
    return fraction === '' ? whole.toString() : `${whole.toString()}.${fraction}`;
  } catch {
    return '';
  }
}
