// Pure shape checks. No I/O, no clock, no state.

/** Maximum size of any single input to the Seal: 64 KiB. */
export const MAX_INPUT_BYTES = 64 * 1024;

const encoder = new TextEncoder();

/** True if `value` is a string whose length is within [min, max] (default 1..256). */
export function isBoundedString(value: unknown, min = 1, max = 256): value is string {
  return typeof value === 'string' && value.length >= min && value.length <= max;
}

/** True if `value` is a safe integer. */
export function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

/** True if `value` is a safe integer within [min, max] inclusive. */
export function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return isInteger(value) && value >= min && value <= max;
}

/** True if `value` is an Instant: a non-negative safe integer (epoch milliseconds). */
export function isInstant(value: unknown): value is number {
  return isInteger(value) && value >= 0;
}

/**
 * Returns the approximate size in bytes of a value (UTF-8 for strings, 8 per number,
 * 1 per boolean, key lengths included), stopping as soon as `limit` is exceeded.
 * Functions are ignored (injected dependencies). Cycles count as oversized.
 */
function sizeExceeds(value: unknown, limit: number): boolean {
  let total = 0;
  const seen = new Set<object>();
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const item = stack.pop();
    if (typeof item === 'string') {
      if (item.length > limit) return true;
      total += encoder.encode(item).length;
    } else if (typeof item === 'number' || typeof item === 'bigint') {
      total += 8;
    } else if (typeof item === 'boolean') {
      total += 1;
    } else if (typeof item === 'object' && item !== null) {
      if (seen.has(item)) return true;
      seen.add(item);
      if (Array.isArray(item)) {
        for (const el of item) stack.push(el);
      } else {
        for (const key of Object.keys(item)) {
          total += encoder.encode(key).length;
          stack.push((item as Record<string, unknown>)[key]);
        }
      }
    }
    if (total > limit) return true;
  }
  return false;
}

/** True if `value` is within the 64 KiB input limit. Never throws. */
export function isWithinSizeLimit(value: unknown, limit: number = MAX_INPUT_BYTES): boolean {
  try {
    return !sizeExceeds(value, limit);
  } catch {
    return false;
  }
}
