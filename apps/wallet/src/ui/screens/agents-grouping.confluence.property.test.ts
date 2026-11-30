// Feature: wallet-video-design, Property 4: Binding grouping is confluent under input order
// **Validates: Requirements 6.10**
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Did } from '@trick-or-trust/seal';
import { groupBindingsByAgent } from './agents-grouping.js';

const agents = ['did:jwk:a', 'did:jwk:b', 'did:jwk:c'] as Did[];

const bindingsArb = fc.uniqueArray(
  fc.record({
    id: fc.string({ minLength: 1, maxLength: 6 }),
    agentDid: fc.constantFrom(...agents),
    // Small range so duplicate timestamps are common.
    createdAt: fc.integer({ min: 0, max: 5 }),
  }),
  { selector: (b) => b.id, maxLength: 20 },
);

const casesArb = bindingsArb.chain((list) =>
  fc
    .array(fc.double({ min: 0, max: 1, noNaN: true }), {
      minLength: list.length,
      maxLength: list.length,
    })
    .map((keys) => ({
      list,
      permuted: list
        .map((b, i) => ({ b, k: keys[i] ?? 0, i }))
        .sort((x, y) => x.k - y.k || x.i - y.i)
        .map((x) => x.b),
    })),
);

describe('Property 4: binding grouping is confluent under input order', () => {
  it('same keys, same newest id and same older ids for any permutation', () => {
    fc.assert(
      fc.property(casesArb, ({ list, permuted }) => {
        const a = groupBindingsByAgent(list);
        const b = groupBindingsByAgent(permuted);
        expect([...a.keys()].sort()).toEqual([...b.keys()].sort());
        for (const [did, group] of a) {
          const other = b.get(did);
          expect(other).toBeDefined();
          expect(other?.newest.id).toBe(group.newest.id);
          expect(other?.older.map((x) => x.id)).toEqual(group.older.map((x) => x.id));
        }
      }),
      { numRuns: 100 },
    );
  });
});
