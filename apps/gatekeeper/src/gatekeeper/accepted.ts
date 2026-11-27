/**
 * Accepted-payload marker (design pipeline step 12, Requirement 6.12).
 *
 * `onBeforeVerify` marks a payment the pipeline accepted; `onBeforeSettle` aborts unless the same payment
 * is marked and the mark is at most 60 s old. The key is the EIP-3009 authorization `nonce` plus `from`.
 * Bounded to 1000 entries: when full, expired marks go first, then the oldest. In memory only.
 */
import type { Clock, Instant } from '@trick-or-trust/seal';

export const ACCEPTED_TTL_MS = 60_000;
export const ACCEPTED_MAX_ENTRIES = 1000;

export interface AcceptedPayloadsOptions {
  readonly clock: Clock;
  /** Default 60 000. */
  readonly ttlMs?: number;
  /** Default 1000. */
  readonly maxEntries?: number;
}

const keyOf = (nonce: string, from: string): string => `${from.toLowerCase()}:${nonce.toLowerCase()}`;

export class AcceptedPayloads {
  private readonly marks = new Map<string, Instant>();
  private readonly clock: Clock;
  private readonly ttlMs: number;
  private readonly max: number;

  constructor(options: AcceptedPayloadsOptions) {
    this.clock = options.clock;
    this.ttlMs = options.ttlMs ?? ACCEPTED_TTL_MS;
    this.max = options.maxEntries ?? ACCEPTED_MAX_ENTRIES;
    if (!Number.isInteger(this.ttlMs) || this.ttlMs < 1) throw new RangeError('ttlMs must be a positive integer');
    if (!Number.isInteger(this.max) || this.max < 1) throw new RangeError('maxEntries must be a positive integer');
  }

  get size(): number {
    return this.marks.size;
  }

  mark(nonce: string, from: string): void {
    const now = this.clock();
    const key = keyOf(nonce, from);
    this.marks.delete(key);
    if (this.marks.size >= this.max) {
      for (const [k, expMs] of this.marks) if (expMs <= now) this.marks.delete(k);
      for (const k of this.marks.keys()) {
        if (this.marks.size < this.max) break;
        this.marks.delete(k);
      }
    }
    this.marks.set(key, now + this.ttlMs);
  }

  /** True while the mark is younger than the lifetime. Does not remove it. */
  has(nonce: string, from: string): boolean {
    const expMs = this.marks.get(keyOf(nonce, from));
    return expMs !== undefined && expMs > this.clock();
  }

  /** True once for a live mark, then false: a payment settles at most once. */
  consume(nonce: string, from: string): boolean {
    const key = keyOf(nonce, from);
    const expMs = this.marks.get(key);
    if (expMs === undefined) return false;
    this.marks.delete(key);
    return expMs > this.clock();
  }
}
