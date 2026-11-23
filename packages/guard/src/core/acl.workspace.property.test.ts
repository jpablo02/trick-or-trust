import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { storeInWorkspace } from './acl.js';

const segArb = fc.stringMatching(/^[A-Za-z0-9_-]{1,8}$/);
const segsArb = fc.array(segArb, { minLength: 1, maxLength: 4 });
const subArb = fc.array(segArb, { minLength: 0, maxLength: 3 });

const rootArb = fc.tuple(fc.constantFrom('win32', 'linux'), segsArb).map(([platform, segs]) => ({
  platform,
  sep: platform === 'win32' ? '\\' : '/',
  root: (platform === 'win32' ? 'C:\\' : '/') + segs.join(platform === 'win32' ? '\\' : '/'),
  segs,
}));

const join = (base: string, sep: string, parts: readonly string[]): string =>
  [base, ...parts].join(sep);

describe('storeInWorkspace properties', () => {
  // Feature: agent-key-store-protection, Property 21: Store_In_Workspace is a pure containment test
  // **Validates: Requirements 19.1, 19.2, 19.4, 19.5, 19.7**
  it('is true for the root itself and anything under it, ignoring empty roots', () => {
    fc.assert(
      fc.property(rootArb, subArb, fc.array(fc.constantFrom('', '  '), { maxLength: 2 }), (r, sub, empties) => {
        const store = join(r.root, r.sep, sub);
        expect(storeInWorkspace(store, [...empties, r.root], r.platform)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  // Feature: agent-key-store-protection, Property 21: Store_In_Workspace is a pure containment test
  // **Validates: Requirements 19.1, 19.2, 19.4, 19.5, 19.7**
  it('is false for sibling-name prefixes, unrelated paths and only-empty roots', () => {
    fc.assert(
      fc.property(rootArb, segArb, subArb, (r, suffix, sub) => {
        const sibling = join(r.root + suffix, r.sep, sub);
        expect(storeInWorkspace(sibling, [r.root], r.platform)).toBe(false);
        const parent = r.root.slice(0, r.root.lastIndexOf(r.sep) + 1);
        const upper = parent === r.root ? r.root : parent;
        // a store above the root is not contained by it
        if (upper.length < r.root.length && upper.replace(/[\\/]+$/, '') !== '' && !/^[A-Za-z]:$/.test(upper.replace(/[\\/]+$/, ''))) {
          expect(storeInWorkspace(upper, [r.root], r.platform)).toBe(false);
        }
        expect(storeInWorkspace(r.root, ['', '   '], r.platform)).toBe(false);
        expect(storeInWorkspace(r.root, [], r.platform)).toBe(false);
      }),
      { numRuns: 200 },
    );
  });

  // Feature: agent-key-store-protection, Property 21: Store_In_Workspace is a pure containment test
  // **Validates: Requirements 19.1, 19.2, 19.4, 19.5, 19.7**
  it('ignores case on win32 only', () => {
    fc.assert(
      fc.property(
        segsArb.filter((s) => s.some((x) => x.toLowerCase() !== x.toUpperCase())),
        subArb,
        (segs, sub) => {
          const root = `C:\\${segs.join('\\')}`;
          const store = join(root.toUpperCase(), '\\', sub);
          expect(storeInWorkspace(store, [root.toLowerCase()], 'win32')).toBe(true);
          const pRoot = `/${segs.join('/')}`;
          const pStore = join(pRoot.toUpperCase(), '/', sub);
          if (pStore !== join(pRoot, '/', sub)) {
            expect(storeInWorkspace(pStore, [pRoot], 'linux')).toBe(false);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
