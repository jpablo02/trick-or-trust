// Feature: wallet-video-design, Property 1: Newest_Binding selection is correct and exhaustive
// **Validates: Requirements 6.7**
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { Did } from '@trick-or-trust/seal';
import { groupBindingsByAgent } from './agents-grouping.js';

const AGENT = 'did:jwk:agent-property' as Did;

// Small createdAt range so duplicate timestamps are common; ids are unique.
const bindingsArb = fc
  .uniqueArray(fc.string({ minLength: 1, maxLength: 6 }), { minLength: 1, maxLength: 12 })
  .chain((ids) =>
    fc
      .array(fc.integer({ min: 0, max: 5 }), { minLength: ids.length, maxLength: ids.length })
      .map((times) => ids.map((id, i) => ({ id, agentDid: AGENT, createdAt: times[i] as number }))),
  );

describe('groupBindingsByAgent (property)', () => {
  it('selects the newest binding and lists every other binding in older exactly once', () => {
    fc.assert(
      fc.property(bindingsArb, (bindings) => {
        const grouped = groupBindingsByAgent(bindings);
        expect(grouped.size).toBe(1);
        const entry = grouped.get(AGENT);
        expect(entry).toBeDefined();
        const { newest, older } = entry!;

        const maxCreatedAt = Math.max(...bindings.map((b) => b.createdAt));
        expect(newest.createdAt).toBe(maxCreatedAt);
        const tied = bindings.filter((b) => b.createdAt === maxCreatedAt).map((b) => b.id);
        expect(newest.id).toBe([...tied].sort()[0]);

        expect(older.length).toBe(bindings.length - 1);
        for (const b of bindings) {
          const count = older.filter((o) => o.id === b.id).length;
          expect(count).toBe(b.id === newest.id ? 0 : 1);
        }
      }),
      { numRuns: 100 },
    );
  });
});
