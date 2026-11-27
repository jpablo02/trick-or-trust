import { isRejectionCode, type RejectionCode } from './reject.js';
import { SHELVES } from './content/load.js';

/** Default and largest size of the Verification_Log (Requirement 10.2). */
export const LOG_DEFAULT_SIZE = 50;
export const LOG_MAX_SIZE = 500;

export interface LogEntry {
  /** Epoch milliseconds. */
  readonly at: number;
  readonly outcome: 'accepted' | 'rejected';
  readonly code?: RejectionCode;
  readonly kind: 'page' | 'notebook';
  /** A known shelf slug, or `-` when the request named none. */
  readonly shelf: string;
  /** Base units. */
  readonly amount: number;
  readonly approved: boolean;
}

export interface VerificationLog {
  /** Copies only the known fields, so nothing else can reach the log. */
  record(entry: LogEntry): void;
  /** Newest first. */
  list(): LogEntry[];
  readonly size: number;
}

/** A size outside [1, 500] or not an integer falls back to the default or the maximum. */
export function clampLogSize(size: number | undefined): number {
  if (size === undefined || !Number.isInteger(size) || size < 1) return LOG_DEFAULT_SIZE;
  return Math.min(size, LOG_MAX_SIZE);
}

const SHELF_SLUGS: ReadonlySet<string> = new Set(SHELVES.map((s) => s.slug));

function clean(entry: LogEntry): LogEntry {
  const base = {
    at: Number.isFinite(entry.at) ? Math.trunc(entry.at) : 0,
    outcome: entry.outcome === 'accepted' ? ('accepted' as const) : ('rejected' as const),
    kind: entry.kind === 'notebook' ? ('notebook' as const) : ('page' as const),
    shelf: SHELF_SLUGS.has(entry.shelf) ? entry.shelf : '-',
    amount: Number.isSafeInteger(entry.amount) && entry.amount >= 0 ? entry.amount : 0,
    approved: entry.approved === true,
  };
  return entry.outcome === 'rejected' && isRejectionCode(entry.code) ? { ...base, code: entry.code } : base;
}

/** Bounded in-memory ring buffer. Resets on restart. */
export function createVerificationLog(size?: number): VerificationLog {
  const max = clampLogSize(size);
  const items: LogEntry[] = [];
  return {
    size: max,
    record(entry) {
      items.push(clean(entry));
      if (items.length > max) items.splice(0, items.length - max);
    },
    list() {
      return items.slice().reverse();
    },
  };
}
