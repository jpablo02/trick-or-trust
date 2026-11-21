/** Fixed test time: 2026-10-31T12:00:00Z, in epoch seconds. */
export const FIXED_NOW_SECONDS = 1_793_448_000;

export interface FixedClock {
  /** Epoch seconds. */
  now(): number;
  /** Epoch milliseconds. */
  nowMs(): number;
  /** Seal-compatible `Clock` (epoch milliseconds). */
  readonly sealClock: () => number;
  advance(seconds: number): void;
  set(seconds: number): void;
}

/** A clock that only moves when the test says so. */
export function createFixedClock(startSeconds: number = FIXED_NOW_SECONDS): FixedClock {
  let current = startSeconds;
  return {
    now: () => current,
    nowMs: () => current * 1000,
    sealClock: () => current * 1000,
    advance(seconds) {
      current += seconds;
    },
    set(seconds) {
      current = seconds;
    },
  };
}
