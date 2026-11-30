/** Number of 5% steps in the Time_Bar fill (0 to 20). */
export const BAR_STEPS = 20;

/**
 * Moves a pointer offset to the Ghost eyes. The offset is in the 96-unit Ghost grid and is
 * scaled down so its length is at most `max` units. Offsets already inside the limit are kept.
 */
export function clampEye(dx: number, dy: number, max = 3.2): { x: number; y: number } {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !(max > 0)) return { x: 0, y: 0 };
  const length = Math.hypot(dx, dy);
  if (length <= max) return { x: dx, y: dy };
  const scale = max / length;
  return { x: dx * scale, y: dy * scale };
}

/**
 * Integer fill step for the Time_Bar, from 0 (empty) to 20 (full), in 5% steps.
 * Returns 0 when the total lifetime is not positive or the remaining time is NaN.
 */
export function barStep(remainingMs: number, totalMs: number): number {
  if (!(totalMs > 0) || Number.isNaN(remainingMs)) return 0;
  const ratio = Math.min(1, Math.max(0, remainingMs / totalMs));
  return Math.round(ratio * BAR_STEPS);
}
