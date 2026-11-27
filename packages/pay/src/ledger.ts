// Spend ledger (Requirement 10; design, "Files in the Agent_Store" and "Locking").
//   payment-spend.json  { "v": 1, "entries": [ { "at": <epoch ms>, "amount": <base units>, "mandateId": <string|null> } ] }
//   payment-spend.lock  exclusive-create file that holds a random owner id
// Parse and serialize are pure. `transactLedger` is the locked read-decide-write. A ledger that is unreadable,
// malformed, too large or of an unknown version always fails; it is never replaced by an empty one.
import { joinPath, type Clock } from '@trick-or-trust/guard';
import { SPEND_WINDOW_MS, type SpendEntry } from '@trick-or-trust/seal';
import type { PayFs } from './deps.js';

export const LEDGER_FILE = 'payment-spend.json';
export const LEDGER_LOCK_FILE = 'payment-spend.lock';
export const LEDGER_VERSION = 1;
export const MAX_LEDGER_ENTRIES = 1000;
export const MAX_LEDGER_BYTES = 128 * 1024;
/** A second caller retries every 50 ms for at most 5 s, then fails with `ledger_busy`. */
export const LOCK_RETRY_MS = 50;
export const LOCK_WAIT_MS = 5000;
/** A lock older than this is taken for a crash leftover and removed once. */
export const LOCK_STALE_MS = 30_000;

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const MAX_ID_LENGTH = 256;
const LOCK_OWNER_BYTES = 8;

// ---- pure: parse and serialize ----

export type LedgerParse = { readonly ok: true; readonly value: SpendEntry[] } | { readonly ok: false };

function isRecordWithKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

function toEntry(raw: unknown): SpendEntry | undefined {
  if (!isRecordWithKeys(raw, ['at', 'amount', 'mandateId'])) return undefined;
  const { at, amount, mandateId } = raw;
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) return undefined;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 1) return undefined;
  if (mandateId !== null && (typeof mandateId !== 'string' || mandateId.length < 1 || mandateId.length > MAX_ID_LENGTH)) return undefined;
  return { at, amount, mandateId };
}

/** Total and strict: any text that is not a valid version 1 ledger within the bounds is `{ ok: false }`. */
export function parseLedger(text: unknown): LedgerParse {
  try {
    if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_LEDGER_BYTES) return { ok: false };
    const data: unknown = JSON.parse(text);
    if (!isRecordWithKeys(data, ['v', 'entries']) || data['v'] !== LEDGER_VERSION) return { ok: false };
    const raw = data['entries'];
    if (!Array.isArray(raw) || raw.length > MAX_LEDGER_ENTRIES) return { ok: false };
    const entries: SpendEntry[] = [];
    for (const item of raw as unknown[]) {
      const entry = toEntry(item);
      if (entry === undefined) return { ok: false };
      entries.push(entry);
    }
    return { ok: true, value: entries };
  } catch {
    return { ok: false };
  }
}

export function serializeLedger(entries: readonly SpendEntry[]): string {
  const list = entries.map((e) => ({ at: e.at, amount: e.amount, mandateId: e.mandateId }));
  return `${JSON.stringify({ v: LEDGER_VERSION, entries: list })}\n`;
}

/** Drops the entries that no longer count (`at <= now - 24 h`). Entries dated in the future stay. */
export function pruneLedger(entries: readonly SpendEntry[], now: number): SpendEntry[] {
  const since = now - SPEND_WINDOW_MS;
  return entries.filter((e) => e.at > since);
}

// ---- in-process mutex ----

export interface LedgerMutex {
  run<T>(key: string, task: () => Promise<T>): Promise<T>;
}

/** One caller at a time per key. Two processes need the lock file; one process needs only this. */
export function createLedgerMutex(): LedgerMutex {
  const tails = new Map<string, Promise<void>>();
  return {
    run<T>(key: string, task: () => Promise<T>): Promise<T> {
      const previous = tails.get(key) ?? Promise.resolve();
      const result = previous.then(task, task);
      const tail = result.then(
        () => undefined,
        () => undefined,
      );
      tails.set(key, tail);
      void tail.then(() => {
        if (tails.get(key) === tail) tails.delete(key);
      });
      return result;
    },
  };
}

const processMutex = createLedgerMutex();

// ---- edge: locked read-decide-write ----

export interface LedgerDeps {
  readonly fs: PayFs;
  readonly clock: Clock;
  readonly storeDir: string;
  /** Random bytes for the lock owner id. */
  readonly random: (bytes: number) => Uint8Array;
  /** The process-wide mutex by default. Tests pass one per simulated process. */
  readonly mutex?: LedgerMutex;
}

export type LedgerFailure = 'ledger_unreadable' | 'ledger_busy' | 'ledger_full';

export type LedgerOutcome<T> =
  | { readonly ok: true; readonly value: T; readonly entries: readonly SpendEntry[] }
  | { readonly ok: false; readonly code: LedgerFailure };

/** What a step wants done under the lock. `append` records one payment with the time of the decision. */
export interface LedgerStep<T> {
  readonly value: T;
  readonly append?: { readonly amount: number; readonly mandateId: string | null };
}

const fail = (code: LedgerFailure): { ok: false; code: LedgerFailure } => ({ ok: false, code });

export function ledgerPath(fs: PayFs, storeDir: string): string {
  return joinPath(fs, storeDir, LEDGER_FILE);
}

function lockPath(fs: PayFs, storeDir: string): string {
  return joinPath(fs, storeDir, LEDGER_LOCK_FILE);
}

/** Reads the ledger without the lock. A missing file is an empty ledger; anything else that is not valid fails. */
export async function readLedger(
  fs: PayFs,
  storeDir: string,
): Promise<{ readonly ok: true; readonly entries: SpendEntry[] } | { readonly ok: false; readonly code: 'ledger_unreadable' }> {
  const path = ledgerPath(fs, storeDir);
  try {
    if (!(await fs.exists(path))) return { ok: true, entries: [] };
    const parsed = parseLedger(await fs.readFile(path, MAX_LEDGER_BYTES));
    return parsed.ok ? { ok: true, entries: parsed.value } : { ok: false, code: 'ledger_unreadable' };
  } catch {
    return { ok: false, code: 'ledger_unreadable' };
  }
}

const toHex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

async function acquire(deps: LedgerDeps, path: string): Promise<{ ok: true; owner: string } | { ok: false; code: LedgerFailure }> {
  const { fs, clock } = deps;
  let owner: string;
  try {
    await fs.mkdirp(deps.storeDir, DIR_MODE);
    owner = toHex(deps.random(LOCK_OWNER_BYTES));
  } catch {
    return fail('ledger_unreadable');
  }
  const startedAt = clock.now();
  let reclaimed = false;
  for (;;) {
    let outcome: 'created' | 'exists';
    try {
      outcome = await fs.createExclusive(path, owner, FILE_MODE);
    } catch {
      return fail('ledger_unreadable');
    }
    if (outcome === 'created') return { ok: true, owner };
    if (!reclaimed) {
      const info = await fs.stat(path).catch(() => undefined);
      if (info !== undefined && clock.now() - info.mtimeMs > LOCK_STALE_MS) {
        reclaimed = true;
        await fs.remove(path).catch(() => undefined);
        continue;
      }
    }
    if (clock.now() - startedAt >= LOCK_WAIT_MS) return fail('ledger_busy');
    await clock.sleep(LOCK_RETRY_MS);
  }
}

/** Removes the lock only when it is still ours. A failure leaves a lock that turns stale after 30 s. */
async function release(deps: LedgerDeps, path: string, owner: string): Promise<void> {
  try {
    if ((await deps.fs.readFile(path, 256)) === owner) await deps.fs.remove(path);
  } catch {
    // Nothing more to do: the lock is reclaimed once it is stale.
  }
}

async function transactLocked<T>(
  deps: LedgerDeps,
  step: (entries: readonly SpendEntry[], now: number) => LedgerStep<T>,
): Promise<LedgerOutcome<T>> {
  const { fs, clock, storeDir } = deps;
  const read = await readLedger(fs, storeDir);
  if (!read.ok) return fail('ledger_unreadable');

  const now = clock.now();
  let decided: LedgerStep<T>;
  try {
    decided = step(read.entries, now);
  } catch {
    return fail('ledger_unreadable');
  }
  if (decided.append === undefined) return { ok: true, value: decided.value, entries: read.entries };

  const kept = pruneLedger(read.entries, now);
  if (kept.length + 1 > MAX_LEDGER_ENTRIES) return fail('ledger_full');
  const next: SpendEntry[] = [...kept, { at: now, amount: decided.append.amount, mandateId: decided.append.mandateId }];
  const text = serializeLedger(next);
  if (Buffer.byteLength(text, 'utf8') > MAX_LEDGER_BYTES) return fail('ledger_full');
  try {
    await fs.writeFileAtomic(ledgerPath(fs, storeDir), text, FILE_MODE);
  } catch {
    return fail('ledger_unreadable');
  }
  return { ok: true, value: decided.value, entries: next };
}

/**
 * Locked read-decide-write. Takes the process mutex and the lock file, reads the ledger, calls `step` with the
 * entries and the instant (`clock.now()` taken under the lock), and, when the step asks for it, appends one entry
 * and writes the file atomically (mode 0600). The lock is released in every case. The step must be quick and
 * must not wait for the Owner or for DPAPI. Failures:
 *   `ledger_unreadable`  the file is unreadable, malformed, too large, of another version, or cannot be written
 *                        (also: the step threw). The file is never touched in the first case.
 *   `ledger_busy`        the lock could not be taken within 5 s.
 *   `ledger_full`        an append would exceed 1000 entries or 128 KiB inside the window.
 */
export async function transactLedger<T>(
  deps: LedgerDeps,
  step: (entries: readonly SpendEntry[], now: number) => LedgerStep<T>,
): Promise<LedgerOutcome<T>> {
  const mutex = deps.mutex ?? processMutex;
  const path = lockPath(deps.fs, deps.storeDir);
  try {
    return await mutex.run(path, async () => {
      const lock = await acquire(deps, path);
      if (!lock.ok) return fail(lock.code);
      try {
        return await transactLocked(deps, step);
      } finally {
        await release(deps, path, lock.owner);
      }
    });
  } catch {
    return fail('ledger_unreadable');
  }
}

/** Records one payment (for example one the Owner approved). Fails exactly like `transactLedger`. */
export function appendSpend(deps: LedgerDeps, amount: number, mandateId: string | null): Promise<LedgerOutcome<undefined>> {
  return transactLedger(deps, () => ({ value: undefined, append: { amount, mandateId } }));
}
