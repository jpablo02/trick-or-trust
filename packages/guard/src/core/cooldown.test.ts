import { describe, expect, it } from 'vitest';
import {
  activeDenials,
  addDenial,
  canonicalJson,
  isCoolingDown,
  isPaused,
  MAX_DENIAL_RECORDS,
  parseDenials,
  serializeDenials,
  type DenialRecord,
} from './cooldown.js';

const COOLDOWN = 600_000;
const NOW = 1_700_000_000_000;
const hash = (n: number): string => n.toString(16).padStart(64, '0');
const rec = (n: number, ageMs: number): DenialRecord => ({ h: hash(n), at: NOW - ageMs });

describe('canonicalJson', () => {
  it('sorts keys at every depth and ignores insertion order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
    expect(canonicalJson({ a: { c: 3, d: 2 }, b: 1 })).toBe('{"a":{"c":3,"d":2},"b":1}');
  });

  it('keeps array order and sorts objects inside arrays', () => {
    expect(canonicalJson([{ b: 1, a: 2 }, 3, 1])).toBe('[{"a":2,"b":1},3,1]');
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
  });

  it('keeps whitespace inside string values, so variations of a command differ', () => {
    expect(canonicalJson({ command: 'echo hola' })).not.toBe(canonicalJson({ command: 'echo hola ' }));
  });

  it('handles undefined as null', () => {
    expect(canonicalJson(undefined)).toBe('null');
  });
});

describe('parseDenials', () => {
  it('reads a valid file', () => {
    const text = serializeDenials([rec(1, 1000)]);
    expect(parseDenials(text)).toEqual([rec(1, 1000)]);
  });

  it.each([
    ['not json'],
    [''],
    ['null'],
    ['[]'],
    ['{"version":2,"entries":[]}'],
    ['{"version":1}'],
    ['{"version":1,"entries":"x"}'],
  ])('returns [] for %j', (text) => {
    expect(parseDenials(text)).toEqual([]);
  });

  it('drops malformed entries and keeps the good ones', () => {
    const good = rec(1, 1000);
    const text = JSON.stringify({
      version: 1,
      entries: [good, null, 5, { h: 'ABC', at: 1 }, { h: hash(2), at: 1.5 }, { h: hash(3), at: '1' }, { h: hash(10).toUpperCase(), at: 1 }],
    });
    expect(parseDenials(text)).toEqual([good]);
  });
});

describe('activeDenials and isCoolingDown', () => {
  it('is active at cooldown minus 1 ms, expired at exactly the cooldown and after', () => {
    const records = [rec(1, COOLDOWN - 1)];
    expect(isCoolingDown(records, hash(1), NOW, COOLDOWN)).toBe(true);
    expect(isCoolingDown([rec(1, COOLDOWN)], hash(1), NOW, COOLDOWN)).toBe(false);
    expect(isCoolingDown([rec(1, COOLDOWN + 1)], hash(1), NOW, COOLDOWN)).toBe(false);
  });

  it('ignores records from the future (clock skew)', () => {
    expect(activeDenials([{ h: hash(1), at: NOW + 1 }], NOW, COOLDOWN)).toEqual([]);
    expect(activeDenials([{ h: hash(1), at: NOW }], NOW, COOLDOWN)).toHaveLength(1);
  });

  it('only matches the same hash', () => {
    expect(isCoolingDown([rec(1, 10)], hash(2), NOW, COOLDOWN)).toBe(false);
  });
});

describe('isPaused', () => {
  const active = (count: number): DenialRecord[] => Array.from({ length: count }, (_, i) => rec(i + 1, 1000 + i));

  it('is false at B - 1, true at B and B + 1 active records', () => {
    expect(isPaused(active(2), NOW, COOLDOWN, 3)).toBe(false);
    expect(isPaused(active(3), NOW, COOLDOWN, 3)).toBe(true);
    expect(isPaused(active(4), NOW, COOLDOWN, 3)).toBe(true);
  });

  it('does not count expired records', () => {
    expect(isPaused([...active(2), rec(9, COOLDOWN)], NOW, COOLDOWN, 3)).toBe(false);
  });

  it('is false with no records, which is also what a corrupt file parses to', () => {
    expect(isPaused(parseDenials('not json'), NOW, COOLDOWN, 1)).toBe(false);
  });
});

describe('addDenial', () => {
  it('replaces an entry with the same hash instead of adding a second one', () => {
    const next = addDenial([rec(1, 5000), rec(2, 4000)], hash(1), NOW);
    expect(next).toEqual([rec(2, 4000), { h: hash(1), at: NOW }]);
  });

  it(`keeps only the newest ${MAX_DENIAL_RECORDS} entries`, () => {
    const many = Array.from({ length: MAX_DENIAL_RECORDS }, (_, i) => ({ h: hash(i + 1), at: NOW - 10_000 + i }));
    const next = addDenial(many, hash(9999), NOW);
    expect(next).toHaveLength(MAX_DENIAL_RECORDS);
    expect(next.at(-1)).toEqual({ h: hash(9999), at: NOW });
    expect(next.some((r) => r.h === hash(1))).toBe(false);
  });
});

describe('serializeDenials', () => {
  it('writes the version 1 shape with only h and at', () => {
    expect(serializeDenials([{ h: hash(1), at: 5 }])).toBe(`{"version":1,"entries":[{"h":"${hash(1)}","at":5}]}`);
  });
});
