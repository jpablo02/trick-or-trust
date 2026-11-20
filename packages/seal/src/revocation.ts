import { fail } from './reasons.js';
import type { Result, RevocationList } from './types.js';

const MAX_ID_LENGTH = 256;

function isValidList(list: unknown): list is RevocationList {
  if (typeof list !== 'object' || list === null) return false;
  const ids = (list as { ids?: unknown }).ids;
  return Array.isArray(ids) && ids.every(isValidId);
}

function isValidId(id: unknown): id is string {
  return typeof id === 'string' && id.length >= 1 && id.length <= MAX_ID_LENGTH;
}

/** Sorted ascending by UTF-16 code units, unique, frozen. */
function normalize(ids: readonly string[]): RevocationList {
  const sorted = [...new Set(ids)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.freeze({ ids: Object.freeze(sorted) });
}

export function emptyRevocationList(): RevocationList {
  return normalize([]);
}

/** Returns a new list containing `id` and all ids of `list`. The input is never modified. */
export function revoke(list: RevocationList, id: unknown): Result<RevocationList> {
  if (!isValidList(list)) return fail('invalid_input');
  if (!isValidId(id)) return fail('invalid_identifier');
  return { ok: true, value: normalize([...list.ids, id]) };
}

/** Fails closed: a malformed list is treated as if every id were revoked. */
export function isRevoked(list: RevocationList, id: string): boolean {
  if (!isValidList(list)) return true;
  return list.ids.includes(id);
}

/**
 * Total. A malformed list serializes to the empty string, which is never valid v1 JSON,
 * so parseRevocationList('') returns invalid_revocation_list (fails closed, never
 * silently becomes an empty list).
 */
export function serializeRevocationList(list: RevocationList): string {
  if (!isValidList(list)) return '';
  return JSON.stringify({ v: 1, ids: list.ids });
}

export function parseRevocationList(text: unknown): Result<RevocationList> {
  if (typeof text !== 'string') return fail('invalid_revocation_list');
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return fail('invalid_revocation_list');
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return fail('invalid_revocation_list');
  }
  const { v, ids } = data as Record<string, unknown>;
  if (v !== 1 || !Array.isArray(ids) || !ids.every(isValidId)) {
    return fail('invalid_revocation_list');
  }
  return { ok: true, value: normalize(ids as string[]) };
}
