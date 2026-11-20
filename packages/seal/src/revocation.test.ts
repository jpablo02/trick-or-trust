import { describe, expect, it } from 'vitest';
import {
  emptyRevocationList,
  isRevoked,
  parseRevocationList,
  revoke,
  serializeRevocationList,
} from './revocation.js';
import type { RevocationList } from './types.js';

function must(list: RevocationList, id: string): RevocationList {
  const r = revoke(list, id);
  if (!r.ok) throw new Error('unexpected failure');
  return r.value;
}

describe('revocation', () => {
  it('starts empty', () => {
    expect(emptyRevocationList().ids).toEqual([]);
  });

  it('adds ids sorted and unique without changing the input', () => {
    const base = must(emptyRevocationList(), 'b');
    const next = must(must(base, 'a'), 'b');
    expect(next.ids).toEqual(['a', 'b']);
    expect(base.ids).toEqual(['b']);
  });

  it('is idempotent', () => {
    const once = must(emptyRevocationList(), 'x');
    expect(must(once, 'x')).toEqual(once);
  });

  it('rejects empty, oversized and non-string ids', () => {
    const empty = emptyRevocationList();
    for (const bad of ['', 'a'.repeat(257), 5, null, undefined]) {
      expect(revoke(empty, bad)).toEqual({ ok: false, reason: 'invalid_identifier' });
    }
    expect(revoke(empty, 'a'.repeat(256)).ok).toBe(true);
  });

  it('handles a malformed list without throwing', () => {
    for (const bad of [0, null, undefined, 'x', {}, { ids: [1] }]) {
      const l = bad as unknown as RevocationList;
      expect(revoke(l, 'id')).toEqual({ ok: false, reason: 'invalid_input' });
      expect(isRevoked(l, 'id')).toBe(true);
      expect(serializeRevocationList(l)).toBe('');
      expect(parseRevocationList(serializeRevocationList(l))).toEqual({
        ok: false,
        reason: 'invalid_revocation_list',
      });
    }
  });

  it('reports membership', () => {
    const list = must(emptyRevocationList(), 'id1');
    expect(isRevoked(list, 'id1')).toBe(true);
    expect(isRevoked(list, 'id2')).toBe(false);
  });

  it('serializes to the v1 format', () => {
    const list = must(must(emptyRevocationList(), 'b'), 'a');
    expect(serializeRevocationList(list)).toBe('{"v":1,"ids":["a","b"]}');
  });

  it('round-trips through serialize and parse', () => {
    const list = must(must(emptyRevocationList(), 'b'), 'a');
    expect(parseRevocationList(serializeRevocationList(list))).toEqual({ ok: true, value: list });
  });

  it('rejects malformed lists', () => {
    const bad: unknown[] = [
      undefined,
      42,
      'not json',
      'null',
      '[]',
      '{"v":2,"ids":[]}',
      '{"v":1}',
      '{"v":1,"ids":"a"}',
      '{"v":1,"ids":[1]}',
      '{"v":1,"ids":[""]}',
      `{"v":1,"ids":["${'a'.repeat(257)}"]}`,
    ];
    for (const text of bad) {
      expect(parseRevocationList(text)).toEqual({ ok: false, reason: 'invalid_revocation_list' });
    }
  });
});
