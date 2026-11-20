import { FAILURE_REASONS } from './types.js';
import type { Failure, FailureReason } from './types.js';

const REASON_SET: ReadonlySet<string> = new Set(FAILURE_REASONS);

export function isFailureReason(value: unknown): value is FailureReason {
  return typeof value === 'string' && REASON_SET.has(value);
}

/** Builds a failure result carrying exactly one reason and no detail field. */
export function fail(reason: FailureReason): Failure {
  return { ok: false, reason };
}
