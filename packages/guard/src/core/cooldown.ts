/** One recorded denial: the SHA-256 hash of the action and the denial time (epoch ms). */
export interface DenialRecord {
  readonly h: string;
  readonly at: number;
}

/** Most records kept in the file. Above the largest burst limit (20), so the cap never hides a burst. */
export const MAX_DENIAL_RECORDS = 256;

const HASH_PATTERN = /^[0-9a-f]{64}$/;

/** JSON text with object keys sorted recursively and no whitespace. Array order is kept. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value)) ?? 'null';
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) out[key] = sortKeys(source[key]);
    return out;
  }
  return value;
}

function toRecord(entry: unknown): DenialRecord | undefined {
  if (entry === null || typeof entry !== 'object') return undefined;
  const { h, at } = entry as { h?: unknown; at?: unknown };
  if (typeof h !== 'string' || !HASH_PATTERN.test(h)) return undefined;
  if (typeof at !== 'number' || !Number.isSafeInteger(at)) return undefined;
  return { h, at };
}

/** Total: returns `[]` for invalid JSON, a wrong version or shape, and drops malformed entries. */
export function parseDenials(text: string): DenialRecord[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (parsed === null || typeof parsed !== 'object') return [];
  const { version, entries } = parsed as { version?: unknown; entries?: unknown };
  if (version !== 1 || !Array.isArray(entries)) return [];
  const out: DenialRecord[] = [];
  for (const entry of entries) {
    const record = toRecord(entry);
    if (record !== undefined) out.push(record);
  }
  return out;
}

/** Keeps entries younger than the cooldown. Entries from the future are dropped (clock skew). */
export function activeDenials(
  records: readonly DenialRecord[],
  now: number,
  cooldownMs: number,
): DenialRecord[] {
  return records.filter((r) => r.at <= now && now - r.at < cooldownMs);
}

/** True when an active record has the same action hash. */
export function isCoolingDown(
  records: readonly DenialRecord[],
  hash: string,
  now: number,
  cooldownMs: number,
): boolean {
  return activeDenials(records, now, cooldownMs).some((r) => r.h === hash);
}

/** True when at least `burst` denials (any actions) are active. */
export function isPaused(
  records: readonly DenialRecord[],
  now: number,
  cooldownMs: number,
  burst: number,
): boolean {
  return activeDenials(records, now, cooldownMs).length >= burst;
}

/** Replaces an existing entry for the same hash, appends the new one and keeps the newest `cap`. */
export function addDenial(
  records: readonly DenialRecord[],
  hash: string,
  now: number,
  cap: number = MAX_DENIAL_RECORDS,
): DenialRecord[] {
  const next = [...records.filter((r) => r.h !== hash), { h: hash, at: now }];
  next.sort((a, b) => a.at - b.at);
  return next.length > cap ? next.slice(next.length - cap) : next;
}

export function serializeDenials(records: readonly DenialRecord[]): string {
  return JSON.stringify({ version: 1, entries: records.map((r) => ({ h: r.h, at: r.at })) });
}
