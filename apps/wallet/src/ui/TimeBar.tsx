import type { JSX } from 'react';

/** At or below this share of the request lifetime, the Time_Bar turns red. */
export const TIME_LOW_RATIO = 0.2;

export interface TimeBarProps {
  /** Time left in milliseconds. Zero or less once the request has expired. */
  remainingMs: number;
  /** Lifetime in milliseconds, counted from when the approval sheet mounted. */
  totalMs: number;
}

/**
 * The share of the lifetime still left, from 0 to 1. Returns 0 when the lifetime is not positive,
 * when the remaining time is NaN, and once the time has run out.
 */
export function remainingFraction(remainingMs: number, totalMs: number): number {
  if (!(totalMs > 0) || Number.isNaN(remainingMs)) return 0;
  return Math.min(1, Math.max(0, remainingMs / totalMs));
}

/**
 * Thin bar under the meta line of the approval sheet. The fill is an SVG rect whose `width`
 * attribute follows the remaining share of the lifetime (0 to 100 in the viewBox), so it shrinks
 * on every clock tick. The red state is the `time-bar--low` class. The countdown text carries the
 * same information, so the bar is decorative.
 */
export function TimeBar({ remainingMs, totalMs }: TimeBarProps): JSX.Element {
  const width = remainingFraction(remainingMs, totalMs) * 100;
  const low = !(totalMs > 0) || remainingMs <= totalMs * TIME_LOW_RATIO;
  const classes = low ? 'time-bar time-bar--low' : 'time-bar';
  return (
    <div className={classes} aria-hidden="true" data-testid="approve-time-bar">
      <svg className="time-bar-svg" viewBox="0 0 100 1" preserveAspectRatio="none" focusable="false" aria-hidden="true">
        <rect className="time-bar-fill" x="0" y="0" width={width} height="1" />
      </svg>
    </div>
  );
}
