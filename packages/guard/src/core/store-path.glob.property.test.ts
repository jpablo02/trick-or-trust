import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { globReaches, splitGlob } from './store-path.js';

// Feature: agent-key-store-protection, Property 15: Glob reach is decided by the literal prefix and the segments
// **Validates: Requirements 14.1, 14.2, 14.3, 14.4, 14.6**

const RUNS = { numRuns: 100 };

const seg = fc.stringMatching(/^[a-z0-9]{2,6}$/);
/** Store path segments (at least two) and the name of a file inside the store. */
const layout = fc.record({
  segs: fc.array(seg, { minLength: 2, maxLength: 5 }),
  file: seg,
  split: fc.nat(),
});

const storeOf = (segs: readonly string[]): string => `/${segs.join('/')}`;

function reaches(glob: string, store: string): boolean {
  const alts = splitGlob(glob);
  if (alts === undefined) return true;
  return alts.some((a) => globReaches(a.prefix, a.rest, store));
}

type Style = 'literal' | 'star' | 'question' | 'suffix' | 'brace' | 'globstar';

const style = fc.constantFrom<Style>('literal', 'star', 'question', 'suffix', 'brace', 'globstar');

function wildcard(name: string, how: Style): string {
  switch (how) {
    case 'literal':
      return name;
    case 'star':
      return '*';
    case 'question':
      return `?${name.slice(1)}`;
    case 'suffix':
      return `${name.slice(0, 1)}*`;
    case 'brace':
      return `{${name},ZZZ}`;
    case 'globstar':
      return '**';
  }
}

describe('globReaches (Property 15)', () => {
  it('is true for a glob over the path from an ancestor to a store file', () => {
    fc.assert(
      fc.property(layout, fc.array(style, { minLength: 6, maxLength: 6 }), (l, styles) => {
        const store = storeOf(l.segs);
        const k = 1 + (l.split % (l.segs.length - 1)); // base keeps 1..n-1 segments
        const base = storeOf(l.segs.slice(0, k));
        const below = [...l.segs.slice(k), l.file];
        const parts = below.map((name, i) => wildcard(name, styles[i] as Style));
        expect(reaches(`${base}/${parts.join('/')}`, store)).toBe(true);
      }),
      RUNS,
    );
  });

  it('is true when the literal prefix is the store or inside it', () => {
    fc.assert(
      fc.property(layout, fc.array(seg, { maxLength: 3 }), fc.array(seg, { maxLength: 2 }), (l, inner, tail) => {
        const store = storeOf(l.segs);
        const prefix = [store, ...inner].join('/');
        const glob = [prefix, '*', ...tail].join('/');
        expect(reaches(glob, store)).toBe(true);
      }),
      RUNS,
    );
  });

  it('is false for a literal segment that cannot match its store path segment, with no ** before it', () => {
    fc.assert(
      fc.property(
        layout,
        fc.array(fc.constantFrom<Style>('literal', 'star', 'question', 'suffix'), { minLength: 6, maxLength: 6 }),
        fc.array(seg, { maxLength: 2 }),
        fc.nat(),
        (l, styles, tail, pick) => {
          const store = storeOf(l.segs);
          const k = 1 + (l.split % (l.segs.length - 1));
          const base = storeOf(l.segs.slice(0, k));
          const below = l.segs.slice(k); // segments up to the store itself
          const bad = pick % below.length;
          const parts = below.map((name, i) => (i === bad ? `X${name}` : wildcard(name, styles[i] as Style)));
          expect(reaches([base, ...parts, ...tail].join('/'), store)).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it('is false when the literal prefix is unrelated to the store', () => {
    fc.assert(
      fc.property(layout, fc.array(seg, { maxLength: 3 }), (l, rest) => {
        const store = storeOf(l.segs);
        const sibling = storeOf([...l.segs.slice(0, -1), `${l.segs[l.segs.length - 1] as string}x`]);
        const other = `/Q${l.segs[0] as string}`;
        expect(reaches([sibling, '*', ...rest].join('/'), store)).toBe(false);
        expect(reaches([other, '**', ...rest].join('/'), store)).toBe(false);
      }),
      RUNS,
    );
  });

  it('lets ** absorb segments that follow it', () => {
    const store = '/a1/b2/c3';
    expect(reaches('/a1/**/zzz', store)).toBe(true);
    expect(reaches('/a1/zzz/**', store)).toBe(false);
  });
});
