import { fail } from './reasons.js';
import type { Result } from './types.js';
import { isWithinSizeLimit } from './validate.js';

/**
 * Error boundary for public Seal functions.
 * - null, undefined or over-64 KiB arguments return `invalid_input` without calling `fn`.
 * - Any thrown error or rejection returns `verification_error`. Nothing is propagated.
 */
export function guard<A extends unknown[], T>(
  fn: (...args: A) => Result<T> | Promise<Result<T>>,
): (...args: A) => Promise<Result<T>> {
  return async (...args: A): Promise<Result<T>> => {
    try {
      for (const arg of args) {
        if (arg === null || arg === undefined || !isWithinSizeLimit(arg)) {
          return fail('invalid_input');
        }
      }
      return await fn(...args);
    } catch {
      return fail('verification_error');
    }
  };
}
