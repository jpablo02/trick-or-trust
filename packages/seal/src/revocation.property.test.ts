import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  emptyRevocationList,
  parseRevocationList,
  revoke,
  serializeRevocationList,
} from './revocation.js';
import type { RevocationList } from './types.js';
import { RUNS } from './testing/config.js';

const validId = fc.string({ minLength: 1, maxLength: 256 });
const invalidId = fc.oneof(
  fc.constant(''),
  fc.string({ minLength: 257, maxLength: 400 }),
);

function listOf(ids: string[]): RevocationList {
  let list = emptyRevocationList();
  for (const id of ids) {
    const r = revoke(list, id);
    if (!r.ok) throw new Error('unexpected failure');
    list = r.value;
  }
  return list;
}

const listArb = fc.array(validId, { maxLength: 30 }).map(listOf);

describe('revocation properties', () => {
  // Feature: seal, Property 19: Revocation list operations
  // **Validates: Requirements 10.1, 10.2, 10.7**
  it('Property 19: revoke adds the id, keeps others, leaves input unchanged, is idempotent', () => {
    fc.assert(
      fc.property(listArb, validId, (list, id) => {
        const before = JSON.stringify(list);
        const r = revoke(list, id);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value.ids).toContain(id);
        for (const old of list.ids) expect(r.value.ids).toContain(old);
        expect(JSON.stringify(list)).toBe(before);
        const again = revoke(r.value, id);
        expect(again.ok).toBe(true);
        if (again.ok) expect(again.value).toEqual(r.value);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 19: Revocation list operations
  it('Property 19: empty or over-256 identifiers are rejected and the list is unchanged', () => {
    fc.assert(
      fc.property(listArb, invalidId, (list, id) => {
        const before = JSON.stringify(list);
        const r = revoke(list, id);
        expect(r).toEqual({ ok: false, reason: 'invalid_identifier' });
        expect(JSON.stringify(list)).toBe(before);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 20: Revocation list serialization round trip
  // **Validates: Requirements 10.4, 10.5, 10.6, 12.6**
  it('Property 20: parse(serialize(l)) equals l', () => {
    fc.assert(
      fc.property(listArb, (list) => {
        const r = parseRevocationList(serializeRevocationList(list));
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.value).toEqual(list);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 20: Revocation list serialization round trip
  it('Property 20: empty list and lists of 1,000 entries round trip', () => {
    const empty = emptyRevocationList();
    const e = parseRevocationList(serializeRevocationList(empty));
    expect(e).toEqual({ ok: true, value: empty });

    fc.assert(
      fc.property(
        fc.uniqueArray(validId, { minLength: 1000, maxLength: 1000 }),
        (ids) => {
          const list = listOf(ids);
          expect(list.ids.length).toBe(1000);
          const r = parseRevocationList(serializeRevocationList(list));
          expect(r.ok).toBe(true);
          if (r.ok) expect(r.value).toEqual(list);
        },
      ),
      { numRuns: 5 },
    );
  });

  // Feature: seal, Property 20: Revocation list serialization round trip
  it('Property 20: unparseable, wrongly structured or invalid-id text yields invalid_revocation_list', () => {
    const bad = fc.oneof(
      fc.string().filter((s) => {
        try {
          JSON.parse(s);
          return false;
        } catch {
          return true;
        }
      }),
      fc.constantFrom('null', '[]', '1', '"x"', '{}', '{"v":2,"ids":[]}', '{"v":1}', '{"v":1,"ids":"a"}'),
      fc
        .oneof(fc.constant(''), fc.string({ minLength: 257, maxLength: 300 }), fc.integer())
        .map((x) => JSON.stringify({ v: 1, ids: ['ok', x] })),
    );
    fc.assert(
      fc.property(bad, (text) => {
        expect(parseRevocationList(text)).toEqual({
          ok: false,
          reason: 'invalid_revocation_list',
        });
      }),
      { numRuns: RUNS },
    );
  });
});
