// Daily ledger of the Library (Requirement 7, Requirement 22.13).
// Pure transitions on a list of entries, plus a small file edge guarded by an in-process mutex.
// The ledger holds only the mandate id, the amount and the time (Requirement 7.9).

import { chmod, mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { checkDailyLimit, MAX_PAYMENT_UNITS, SPEND_WINDOW_MS, spentInWindow } from '@trick-or-trust/seal';
import type { SpendEntry } from '@trick-or-trust/seal';

export const LEDGER_FILE_NAME = 'ledger.json';
export const LEDGER_VERSION = 1;
export const LEDGER_MAX_ENTRIES = 5000;
export const LEDGER_MAX_BYTES = 256 * 1024;
const MAX_MANDATE_ID_LENGTH = 256;

export interface LedgerEntry {
  /** Mandate id. */
  readonly m: string;
  /** Amount in USDC base units. */
  readonly a: number;
  /** Epoch milliseconds. */
  readonly t: number;
}

export type LedgerRejectReason = 'daily_limit_exceeded' | 'ledger_unavailable';

export type LedgerResult =
  | { readonly ok: true; readonly remaining: number; readonly overDailyLimit: boolean }
  | { readonly ok: false; readonly reason: LedgerRejectReason };

export interface RecordRequest {
  readonly mandateId: string;
  /** Base units, 1..MAX_PAYMENT_UNITS. */
  readonly amount: number;
  readonly maxAmountPerDay: number;
  /**
   * Called inside the lock only when the daily check fails. Returning true records the amount anyway
   * (an approved purchase, Requirement 22.13). Absent or false: reject with `daily_limit_exceeded`.
   */
  readonly approve?: () => boolean | Promise<boolean>;
  /**
   * Called inside the lock after the daily check passed and before the entry is written. The pipeline
   * commits its nonce here ("nonce, then ledger"). Returning anything but true, or throwing, writes nothing
   * and rejects with `ledger_unavailable`.
   */
  readonly commit?: () => boolean | Promise<boolean>;
}

// ---- pure part ----

type Parsed = { readonly ok: true; readonly entries: LedgerEntry[] } | { readonly ok: false };

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

/** Total: parses the file text. Anything that is not exactly `{v:1, entries:[{m,a,t}]}` within bounds is rejected. */
export function parseLedger(text: string): Parsed {
  try {
    if (Buffer.byteLength(text, 'utf8') > LEDGER_MAX_BYTES) return { ok: false };
    const data: unknown = JSON.parse(text);
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return { ok: false };
    const keys = Object.keys(data);
    if (keys.length !== 2 || !keys.includes('v') || !keys.includes('entries')) return { ok: false };
    const { v, entries } = data as { v: unknown; entries: unknown };
    if (v !== LEDGER_VERSION || !Array.isArray(entries) || entries.length > LEDGER_MAX_ENTRIES) return { ok: false };
    const out: LedgerEntry[] = [];
    for (const e of entries as unknown[]) {
      if (typeof e !== 'object' || e === null || Array.isArray(e)) return { ok: false };
      const k = Object.keys(e);
      if (k.length !== 3 || !k.includes('m') || !k.includes('a') || !k.includes('t')) return { ok: false };
      const { m, a, t } = e as { m: unknown; a: unknown; t: unknown };
      if (typeof m !== 'string' || m.length === 0 || m.length > MAX_MANDATE_ID_LENGTH) return { ok: false };
      if (!isInt(a) || a < 1 || a > MAX_PAYMENT_UNITS || !isInt(t) || t < 0) return { ok: false };
      out.push({ m, a, t });
    }
    return { ok: true, entries: out };
  } catch {
    return { ok: false };
  }
}

export function serializeLedger(entries: readonly LedgerEntry[]): string {
  return JSON.stringify({ v: LEDGER_VERSION, entries: entries.map((e) => ({ m: e.m, a: e.a, t: e.t })) });
}

const toSpend = (entries: readonly LedgerEntry[]): SpendEntry[] =>
  entries.map((e) => ({ at: e.t, amount: e.a, mandateId: e.m }));

/**
 * Pure transition. Prunes entries older than the Seal window, checks the daily limit with the Seal and
 * appends the new entry. `undefined` means the transition is refused (bounds or bad input).
 */
export function applyRecord(
  entries: readonly LedgerEntry[],
  req: Pick<RecordRequest, 'mandateId' | 'amount' | 'maxAmountPerDay'>,
  now: number,
  allowOver: boolean,
):
  | { readonly kind: 'ok'; readonly entries: LedgerEntry[]; readonly remaining: number; readonly over: boolean }
  | { readonly kind: 'over' }
  | { readonly kind: 'invalid' } {
  if (
    !isInt(now) ||
    now < 0 ||
    typeof req.mandateId !== 'string' ||
    req.mandateId.length === 0 ||
    req.mandateId.length > MAX_MANDATE_ID_LENGTH ||
    !isInt(req.amount) ||
    req.amount < 1 ||
    req.amount > MAX_PAYMENT_UNITS
  ) {
    return { kind: 'invalid' };
  }
  const kept = entries.filter((e) => e.t > now - SPEND_WINDOW_MS);
  const spent = spentInWindow(toSpend(kept), now, req.mandateId);
  if (!spent.ok) return { kind: 'invalid' };
  const check = checkDailyLimit({ spent: spent.value, amount: req.amount, maxAmountPerDay: req.maxAmountPerDay });
  let remaining = 0;
  let over = false;
  if (check.ok) {
    remaining = check.value.remaining;
  } else if (check.reason === 'daily_limit_exceeded') {
    if (!allowOver) return { kind: 'over' };
    over = true;
  } else {
    return { kind: 'invalid' };
  }
  if (kept.length >= LEDGER_MAX_ENTRIES) return { kind: 'invalid' };
  return { kind: 'ok', entries: [...kept, { m: req.mandateId, a: req.amount, t: now }], remaining, over };
}

// ---- file edge ----

export interface DailyLedgerOptions {
  readonly dir: string;
  readonly clock: () => number;
}

type Loaded = { readonly ok: true; readonly entries: LedgerEntry[] } | { readonly ok: false };

export class DailyLedger {
  private readonly file: string;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly opts: DailyLedgerOptions) {
    this.file = join(opts.dir, LEDGER_FILE_NAME);
  }

  /** Decides and records one amount, one request at a time. Never throws. */
  record(req: RecordRequest): Promise<LedgerResult> {
    const run = this.tail.then(() => this.recordLocked(req));
    this.tail = run.catch(() => undefined);
    return run.catch((): LedgerResult => ({ ok: false, reason: 'ledger_unavailable' }));
  }

  /** Checks that the ledger can be read, without writing. A missing file counts as empty. */
  async check(): Promise<boolean> {
    const run = this.tail.then(() => this.load());
    this.tail = run.catch(() => undefined);
    try {
      return (await run).ok;
    } catch {
      return false;
    }
  }

  private async load(): Promise<Loaded> {
    try {
      const info = await stat(this.file);
      if (!info.isFile() || info.size > LEDGER_MAX_BYTES) return { ok: false };
      const parsed = parseLedger(await readFile(this.file, 'utf8'));
      return parsed.ok ? { ok: true, entries: parsed.entries } : { ok: false };
    } catch (error) {
      // Only a file that does not exist starts an empty ledger. Any other error leaves it untouched.
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return { ok: true, entries: [] };
      return { ok: false };
    }
  }

  private async recordLocked(req: RecordRequest): Promise<LedgerResult> {
    const loaded = await this.load();
    if (!loaded.ok) return { ok: false, reason: 'ledger_unavailable' };
    const now = this.opts.clock();

    let result = applyRecord(loaded.entries, req, now, false);
    if (result.kind === 'over') {
      let approved = false;
      try {
        approved = req.approve === undefined ? false : (await req.approve()) === true;
      } catch {
        approved = false;
      }
      if (!approved) return { ok: false, reason: 'daily_limit_exceeded' };
      result = applyRecord(loaded.entries, req, now, true);
    }
    if (result.kind !== 'ok') return { ok: false, reason: 'ledger_unavailable' };

    if (req.commit !== undefined) {
      let committed = false;
      try {
        committed = (await req.commit()) === true;
      } catch {
        committed = false;
      }
      if (!committed) return { ok: false, reason: 'ledger_unavailable' };
    }

    const text = serializeLedger(result.entries);
    if (Buffer.byteLength(text, 'utf8') > LEDGER_MAX_BYTES) return { ok: false, reason: 'ledger_unavailable' };
    try {
      await this.atomicWrite(text);
    } catch {
      return { ok: false, reason: 'ledger_unavailable' };
    }
    return { ok: true, remaining: result.remaining, overDailyLimit: result.over };
  }

  private async atomicWrite(text: string): Promise<void> {
    await mkdir(this.opts.dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      const handle = await open(tmp, 'w', 0o600);
      try {
        await handle.writeFile(text, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await chmod(tmp, 0o600);
      await rename(tmp, this.file);
    } catch (error) {
      await unlink(tmp).catch(() => undefined);
      throw error;
    }
  }
}
