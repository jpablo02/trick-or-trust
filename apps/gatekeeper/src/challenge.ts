// Nonce book and challenge header of the Gatekeeper (Requirement 4, Requirement 6.14).
// In memory only: a restart empties the book, so every older nonce becomes unknown.
import { randomBytes } from 'node:crypto';
import type { Clock, Instant, NonceStore } from '@trick-or-trust/seal';

/** Most entries a book holds. When full, expired entries go first, then the oldest. */
export const NONCE_BOOK_MAX_ENTRIES = 10_000;
/** Nonce lifetime bounds and default, in seconds (Requirement 4.3). */
export const CHALLENGE_MIN_LIFETIME_SECONDS = 30;
export const CHALLENGE_MAX_LIFETIME_SECONDS = 300;
export const CHALLENGE_DEFAULT_LIFETIME_SECONDS = 180;
/** 128 bits written as base64url without padding. */
export const NONCE_BYTES = 16;
export const NONCE_LENGTH = 22;

const NONCE_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export type NonceState = 'issued' | 'reserved' | 'used';
/** `unknown`: never issued, expired or evicted. `used`: already used or reserved by another request. */
export type ReserveResult = 'reserved' | 'unknown' | 'used';

export interface Challenge {
  readonly nonce: string;
  /** Unix seconds. */
  readonly exp: number;
}

export interface NonceBookOptions {
  readonly clock: Clock;
  /** Seconds, an integer from 30 to 300. Default 180. */
  readonly lifetimeSeconds?: number;
  /** Default 10000. Tests may lower it. */
  readonly maxEntries?: number;
  /** Source of 16 random bytes. Default: Node's CSPRNG. */
  readonly randomBytes?: (size: number) => Uint8Array;
}

interface Entry {
  /** Expiry in epoch milliseconds. */
  readonly expMs: Instant;
  state: NonceState;
}

function checkMaxEntries(value: number): number {
  if (!Number.isInteger(value) || value < 1) throw new RangeError('maxEntries must be a positive integer');
  return value;
}

/** Drops expired entries first, then the oldest, until there is room for one more. */
function makeRoom(map: Map<string, Entry>, max: number, now: Instant): void {
  if (map.size < max) return;
  purgeMap(map, now);
  for (const key of map.keys()) {
    if (map.size < max) break;
    map.delete(key);
  }
}

function purgeMap(map: Map<string, Entry>, now: Instant): number {
  let removed = 0;
  for (const [key, entry] of map) {
    if (entry.expMs <= now) {
      map.delete(key);
      removed += 1;
    }
  }
  return removed;
}

export function isWellFormedNonce(value: unknown): value is string {
  return typeof value === 'string' && NONCE_PATTERN.test(value);
}

export class NonceBook {
  private readonly entries = new Map<string, Entry>();
  private readonly clock: Clock;
  private readonly lifetimeMs: number;
  private readonly max: number;
  private readonly random: (size: number) => Uint8Array;

  constructor(options: NonceBookOptions) {
    const lifetime = options.lifetimeSeconds ?? CHALLENGE_DEFAULT_LIFETIME_SECONDS;
    if (
      !Number.isInteger(lifetime) ||
      lifetime < CHALLENGE_MIN_LIFETIME_SECONDS ||
      lifetime > CHALLENGE_MAX_LIFETIME_SECONDS
    ) {
      throw new RangeError('lifetimeSeconds must be an integer from 30 to 300');
    }
    this.clock = options.clock;
    this.lifetimeMs = lifetime * 1000;
    this.max = checkMaxEntries(options.maxEntries ?? NONCE_BOOK_MAX_ENTRIES);
    this.random = options.randomBytes ?? ((size) => randomBytes(size));
  }

  get size(): number {
    return this.entries.size;
  }

  /** Issues a fresh single-use nonce. `exp` is rounded down to whole seconds, so it never exceeds the lifetime. */
  issue(now: Instant = this.clock()): Challenge {
    let nonce = '';
    do {
      nonce = Buffer.from(this.random(NONCE_BYTES)).toString('base64url');
    } while (this.entries.has(nonce));
    makeRoom(this.entries, this.max, now);
    const exp = Math.floor((now + this.lifetimeMs) / 1000);
    this.entries.set(nonce, { expMs: exp * 1000, state: 'issued' });
    return { nonce, exp };
  }

  /** Atomic in the single event loop: an issued, unexpired nonce becomes reserved for exactly one caller. */
  reserve(nonce: string, now: Instant = this.clock()): ReserveResult {
    const entry = this.entries.get(nonce);
    if (entry === undefined) return 'unknown';
    if (entry.expMs <= now) {
      this.entries.delete(nonce);
      return 'unknown';
    }
    if (entry.state !== 'issued') return 'used';
    entry.state = 'reserved';
    return 'reserved';
  }

  /** Expiry of a nonce the book still holds, in epoch milliseconds. `undefined` when unknown or expired. */
  expiresAt(nonce: string, now: Instant = this.clock()): Instant | undefined {
    const entry = this.entries.get(nonce);
    if (entry === undefined || entry.expMs <= now) return undefined;
    return entry.expMs;
  }

  /** Marks a reserved nonce as used. It stays until it expires, so a replay is `used`. */
  commit(nonce: string): boolean {
    const entry = this.entries.get(nonce);
    if (entry?.state !== 'reserved') return false;
    entry.state = 'used';
    return true;
  }

  /** Gives a reserved nonce back after a rejection, so an earlier failure does not burn it. */
  release(nonce: string): boolean {
    const entry = this.entries.get(nonce);
    if (entry?.state !== 'reserved') return false;
    entry.state = 'issued';
    return true;
  }

  /** Removes expired entries. Returns how many were removed. */
  purge(now: Instant = this.clock()): number {
    return purgeMap(this.entries, now);
  }

  /** Seal `NonceStore` over the book: reserve and commit in one step. Unknown, expired and used are `already_used`. */
  asNonceStore(): NonceStore {
    return {
      consume: (nonce) => {
        if (this.reserve(nonce) !== 'reserved') return Promise.resolve('already_used');
        this.commit(nonce);
        return Promise.resolve('consumed');
      },
    };
  }

  /**
   * Seal `NonceStore` for one nonce that `reserve` already accepted: it answers `consumed` for that nonce
   * once and `already_used` for anything else. The real commit comes later, from the caller.
   */
  reservedStore(reservedNonce: string): NonceStore {
    let taken = false;
    return {
      consume: (nonce) => {
        if (taken || nonce !== reservedNonce) return Promise.resolve('already_used');
        taken = true;
        return Promise.resolve('consumed');
      },
    };
  }
}

export interface ExpiringNonceStoreOptions {
  readonly clock: Clock;
  /** How long a seen nonce is remembered, in seconds. */
  readonly ttlSeconds: number;
  readonly maxEntries?: number;
}

/**
 * Bounded store of nonces that were already seen (approval nonces). The Seal `NonceStore` rules:
 * `consumed` the first time, `already_used` while the entry lives. Same bound and eviction as `NonceBook`.
 */
export class ExpiringNonceStore implements NonceStore {
  private readonly entries = new Map<string, Entry>();
  private readonly clock: Clock;
  private readonly ttlMs: number;
  private readonly max: number;

  constructor(options: ExpiringNonceStoreOptions) {
    if (!Number.isInteger(options.ttlSeconds) || options.ttlSeconds < 1) {
      throw new RangeError('ttlSeconds must be a positive integer');
    }
    this.clock = options.clock;
    this.ttlMs = options.ttlSeconds * 1000;
    this.max = checkMaxEntries(options.maxEntries ?? NONCE_BOOK_MAX_ENTRIES);
  }

  get size(): number {
    return this.entries.size;
  }

  consume(nonce: string): Promise<'consumed' | 'already_used'> {
    const now = this.clock();
    const entry = this.entries.get(nonce);
    if (entry !== undefined && entry.expMs > now) return Promise.resolve('already_used');
    this.entries.delete(nonce);
    makeRoom(this.entries, this.max, now);
    this.entries.set(nonce, { expMs: now + this.ttlMs, state: 'used' });
    return Promise.resolve('consumed');
  }

  purge(now: Instant = this.clock()): number {
    return purgeMap(this.entries, now);
  }
}

const AUDIENCE_PATTERN = /^[\x21-\x7e]+$/;

/** `TTT-Challenge` header value: `v=1; aud=<origin>; nonce=<n>; exp=<unix seconds>`. */
export function buildChallengeHeader(challenge: { aud: string; nonce: string; exp: number }): string {
  if (!AUDIENCE_PATTERN.test(challenge.aud) || challenge.aud.includes(';')) {
    throw new TypeError('invalid audience');
  }
  if (!isWellFormedNonce(challenge.nonce)) throw new TypeError('invalid nonce');
  if (!Number.isSafeInteger(challenge.exp) || challenge.exp < 0) throw new TypeError('invalid exp');
  return `v=1; aud=${challenge.aud}; nonce=${challenge.nonce}; exp=${challenge.exp}`;
}
