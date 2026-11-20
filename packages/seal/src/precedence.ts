import type { FailureReason } from './types.js';

/** A check outcome: `true` means the check passed. A thunk is evaluated lazily. */
export type CheckOutcome = boolean | (() => boolean);

/**
 * Returns exactly one failure reason: the first reason in `order` whose check did not pass.
 * Reasons in `order` with no entry in `checks` count as passed. Entries not in `order` are ignored.
 * Returns `undefined` when every check passes.
 */
export function firstFailure<R extends FailureReason>(
  checks: Readonly<Partial<Record<R, CheckOutcome>>>,
  order: readonly R[],
): R | undefined {
  for (const reason of order) {
    const check = checks[reason];
    if (check === undefined) continue;
    const passed = typeof check === 'function' ? check() : check;
    if (!passed) return reason;
  }
  return undefined;
}
