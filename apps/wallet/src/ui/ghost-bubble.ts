import { ghostBubble } from './messages.js';

/** A random source that returns a number in [0, 1), the same contract as Math.random. */
export type RandomSource = () => number;

/**
 * Picks one entry of a non-empty list with an injected random source. The caller decides where the
 * number comes from, so tests can choose the entry. A value outside [0, 1) is clamped to the list.
 * A non-finite value picks the first entry.
 */
export function pick<T>(lines: readonly T[], random: RandomSource): T {
  if (lines.length === 0) throw new RangeError('pick needs at least one line');
  const r = random();
  const raw = Number.isFinite(r) ? Math.floor(r * lines.length) : 0;
  const index = Math.min(lines.length - 1, Math.max(0, raw));
  return lines[index] as T;
}

export type BubbleKind = keyof typeof ghostBubble;

/** Picks the speech bubble line for one decision. */
export function pickBubbleLine(kind: BubbleKind, random: RandomSource): string {
  return pick(ghostBubble[kind], random);
}
