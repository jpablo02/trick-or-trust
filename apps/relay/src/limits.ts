import type { Context, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { MAX_BODY_BYTES, RATE_WINDOW_MS } from './constants.js';

/*
 * Relay limits. Independent of the store: everything takes plain counts,
 * clocks and callbacks. Requirements 4.7, 5.1, 5.3, 5.4, 5.5, 5.6.
 */

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

function reject(c: Context, status: 413 | 429 | 503, error: string, extra?: Record<string, string>): Response {
  return c.json({ error }, status, { ...NO_STORE, ...extra });
}

/** 8,192-byte body cap. Answers 413 before any handler parses the body (Req 5.1). */
export function bodyLimitMiddleware(maxSize: number = MAX_BODY_BYTES): MiddlewareHandler {
  return bodyLimit({
    maxSize,
    onError: (c) => reject(c, 413, 'payload_too_large'),
  });
}

/* ------------------------------ rate limiter ------------------------------ */

export type RateDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export interface RateLimiter {
  /** Counts one request from `address` at `now`. */
  check(address: string, now: number): RateDecision;
  /** Drops counters whose window has ended (Req 5.6). */
  purge(now: number): void;
  /** Number of tracked addresses. */
  size(): number;
}

/** Fixed window per address: at most `limit` requests per 60 s window (Req 5.3). */
export function createRateLimiter(limit: number, windowMs: number = RATE_WINDOW_MS): RateLimiter {
  const windows = new Map<string, { start: number; count: number }>();
  return {
    check(address, now) {
      let w = windows.get(address);
      if (w === undefined || now - w.start >= windowMs || now < w.start) {
        w = { start: now, count: 0 };
        windows.set(address, w);
      }
      if (w.count >= limit) {
        const remaining = w.start + windowMs - now;
        return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(remaining / 1000)) };
      }
      w.count += 1;
      return { allowed: true };
    },
    purge(now) {
      for (const [address, w] of windows) {
        if (now - w.start >= windowMs) windows.delete(address);
      }
    },
    size: () => windows.size,
  };
}

/** Middleware answering 429 with `Retry-After` (whole seconds until the window ends). */
export function rateLimitMiddleware(
  limiter: RateLimiter,
  clock: () => number,
  clientAddress: (c: Context) => string,
): MiddlewareHandler {
  return async (c, next) => {
    const decision = limiter.check(clientAddress(c), clock());
    if (!decision.allowed) {
      return reject(c, 429, 'rate_limited', { 'Retry-After': String(decision.retryAfterSeconds) });
    }
    await next();
  };
}

/* ------------------------------ capacity checks ---------------------------- */

/** True when a new challenge may be stored. Never evicts (Req 5.4). */
export function hasChallengeCapacity(storedCount: number, maxChallenges: number): boolean {
  return storedCount < maxChallenges;
}

/** The 503 answer for a full challenge store. */
export function storeFullResponse(c: Context): Response {
  return reject(c, 503, 'store_full');
}

/** The 503 answer for too many concurrent polls. */
export function tooManyPollsResponse(c: Context): Response {
  return reject(c, 503, 'too_many_polls');
}

/* ----------------------------- long-poll waiters --------------------------- */

/** How a held poll ended. */
export type WaitResult = 'notified' | 'timeout' | 'aborted';

export interface PollRegistry {
  /**
   * Holds a poll on `id` for at most `holdMs`. Returns `undefined` when the
   * concurrent-poll maximum is reached (caller answers 503; polls already in
   * progress are untouched, Req 5.5). Otherwise resolves when `notify(id)` is
   * called, the hold time passes, or `signal` aborts. The slot is released
   * before the promise resolves. Never rejects.
   */
  hold(id: string, holdMs: number, signal?: AbortSignal): Promise<WaitResult> | undefined;
  /** Wakes every poll held on `id`. Returns how many were woken. */
  notify(id: string): number;
  /** Number of polls currently held. */
  active(): number;
}

export function createPollRegistry(maxPolls: number): PollRegistry {
  const waiters = new Map<string, Set<(r: WaitResult) => void>>();
  let active = 0;

  return {
    hold(id, holdMs, signal) {
      if (active >= maxPolls) return undefined;
      active += 1;
      return new Promise<WaitResult>((resolve) => {
        let done = false;
        const finish = (result: WaitResult): void => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          const set = waiters.get(id);
          if (set !== undefined) {
            set.delete(finish);
            if (set.size === 0) waiters.delete(id);
          }
          active -= 1;
          resolve(result);
        };
        const onAbort = (): void => finish('aborted');
        const timer = setTimeout(() => finish('timeout'), holdMs);
        let set = waiters.get(id);
        if (set === undefined) {
          set = new Set();
          waiters.set(id, set);
        }
        set.add(finish);
        if (signal?.aborted === true) finish('aborted');
        else signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
    notify(id) {
      const set = waiters.get(id);
      if (set === undefined) return 0;
      const pending = [...set];
      for (const finish of pending) finish('notified');
      return pending.length;
    },
    active: () => active,
  };
}
