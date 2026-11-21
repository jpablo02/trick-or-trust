import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  emptyRevocationList,
  isRevoked,
  parseRevocationList,
  serializeRevocationList,
} from '@trick-or-trust/seal';
import type { RevocationList } from '@trick-or-trust/seal';
import { RUNS } from '../testing/constants';
import { revocationIdArb } from '../testing/generators';
import { revokeId } from './revocation';

// Feature: wallet, Property 6: Revocation list round-trip, idempotence and monotonicity
// **Validates: Requirements 13.9, 13.10, 13.11, 16.4**

function build(ids: readonly string[]): RevocationList {
  let list = emptyRevocationList();
  for (const id of ids) {
    const r = revokeId(list, id);
    if (!r.ok) throw new Error(`generator produced an invalid id: ${r.reason}`);
    list = r.value;
  }
  return list;
}

const listArb = fc.array(revocationIdArb, { maxLength: 100 }).map(build);

describe('Feature: wallet, Property 6: Revocation list round-trip, idempotence and monotonicity', () => {
  it('serialize, parse, serialize gives an equal list', () => {
    fc.assert(
      fc.property(listArb, (list) => {
        const text = serializeRevocationList(list);
        const parsed = parseRevocationList(text);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.value).toEqual(list);
        expect(serializeRevocationList(parsed.value)).toBe(text);
      }),
      { numRuns: RUNS },
    );
  });

  it('revoking an id twice equals revoking it once', () => {
    fc.assert(
      fc.property(listArb, revocationIdArb, (list, id) => {
        const once = revokeId(list, id);
        expect(once.ok).toBe(true);
        if (!once.ok) return;
        const twice = revokeId(once.value, id);
        expect(twice.ok).toBe(true);
        if (!twice.ok) return;
        expect(twice.value).toEqual(once.value);
        expect(serializeRevocationList(twice.value)).toBe(serializeRevocationList(once.value));
      }),
      { numRuns: RUNS },
    );
  });

  it('revoking never removes an existing id and always adds the new one', () => {
    fc.assert(
      fc.property(listArb, revocationIdArb, (list, id) => {
        const next = revokeId(list, id);
        expect(next.ok).toBe(true);
        if (!next.ok) return;
        for (const existing of list.ids) expect(isRevoked(next.value, existing)).toBe(true);
        expect(isRevoked(next.value, id)).toBe(true);
        expect(next.value.ids.length).toBeGreaterThanOrEqual(list.ids.length);
      }),
      { numRuns: RUNS },
    );
  });
});
