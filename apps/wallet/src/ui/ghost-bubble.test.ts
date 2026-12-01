import { describe, expect, it, vi } from 'vitest';
import { pick, pickBubbleLine } from './ghost-bubble.js';
import { ghostBubble } from './messages.js';

describe('pick', () => {
  const lines = ['a', 'b', 'c'] as const;

  it('chooses the entry from the injected random source', () => {
    expect(pick(lines, () => 0)).toBe('a');
    expect(pick(lines, () => 0.34)).toBe('b');
    expect(pick(lines, () => 0.67)).toBe('c');
  });

  it('calls the random source exactly once', () => {
    const random = vi.fn(() => 0.5);
    pick(lines, random);
    expect(random).toHaveBeenCalledTimes(1);
  });

  it('clamps a value of 1 or more to the last entry and a negative value to the first', () => {
    expect(pick(lines, () => 1)).toBe('c');
    expect(pick(lines, () => 7)).toBe('c');
    expect(pick(lines, () => -0.5)).toBe('a');
  });

  it('picks the first entry for a value that is not finite', () => {
    expect(pick(lines, () => Number.NaN)).toBe('a');
    expect(pick(lines, () => Number.POSITIVE_INFINITY)).toBe('a');
  });

  it('gives every entry its own slice of the range', () => {
    const n = ghostBubble.delivered.length;
    ghostBubble.delivered.forEach((line, i) => {
      expect(pick(ghostBubble.delivered, () => (i + 0.5) / n)).toBe(line);
    });
  });

  it('throws for an empty list', () => {
    expect(() => pick([] as readonly string[], () => 0)).toThrow(RangeError);
  });
});

describe('pickBubbleLine', () => {
  it('returns a denied line for a denial and a delivered line for a delivered approval', () => {
    expect(pickBubbleLine('denied', () => 0)).toBe(ghostBubble.denied[0]);
    expect(pickBubbleLine('denied', () => 0.99)).toBe(ghostBubble.denied[1]);
    expect(pickBubbleLine('delivered', () => 0)).toBe(ghostBubble.delivered[0]);
    expect(pickBubbleLine('delivered', () => 0.99)).toBe(ghostBubble.delivered[2]);
  });
});
