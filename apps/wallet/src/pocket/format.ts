/**
 * Display helpers for the pocket. Pure: no clock read, no network. Callers pass the time and the words.
 */
import { formatUsdc } from '@trick-or-trust/seal';

/** Share of the daily budget from which the bar turns red. */
export const BUDGET_ALERT_PERCENT = 90;

const UNITS_PER_CENT = 10_000;
const MS_PER_DAY = 86_400_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/**
 * Test USDC base units with two decimals. The value is cut, never rounded up, so the Owner never sees more money
 * than the pocket holds. Returns '' for a value that is not a non-negative safe integer.
 */
export function formatUsdcCents(units: number): string {
  if (!Number.isSafeInteger(units) || units < 0) return '';
  const cents = Math.floor(units / UNITS_PER_CENT);
  const whole = Math.floor(cents / 100);
  return `${whole}.${String(cents % 100).padStart(2, '0')}`;
}

/** A signed purchase amount, for example "−0.001". The sign is the Unicode minus. */
export function signedUsdc(units: number): string {
  return `\u2212${formatUsdc(units)}`;
}

/** The first six and the last four characters of an address, for example "0x3177…3d9b". */
export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}\u2026${address.slice(-4)}`;
}

/** The public Base Sepolia explorer page of a transaction. The hash must be a checked `0x` hash. */
export function basescanTxUrl(hash: string): string {
  return `https://sepolia.basescan.org/tx/${hash}`;
}

/** Share of the daily budget that is spent, from 0 to 100. Undefined when the budget is not known. */
export function budgetPercent(spent: number, max: number): number | undefined {
  if (!Number.isSafeInteger(spent) || !Number.isSafeInteger(max) || spent < 0 || max <= 0) return undefined;
  return Math.min(100, (spent * 100) / max);
}

/**
 * When a purchase happened, in the device's local time: "today 10:27", "yesterday 10:27", or "3 Dec 10:27".
 * The day is compared by calendar day, so it does not depend on 24-hour arithmetic.
 */
export function purchaseTime(at: number, now: number, words: { readonly today: string; readonly yesterday: string }): string {
  const when = new Date(at);
  const clock = `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
  const dayOf = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((dayOf(new Date(now)) - dayOf(when)) / MS_PER_DAY);
  if (days <= 0) return `${words.today} ${clock}`;
  if (days === 1) return `${words.yesterday} ${clock}`;
  return `${when.getDate()} ${MONTHS[when.getMonth()]} ${clock}`;
}
