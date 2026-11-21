import type { Clock } from './deps.js';

export interface RateLimiter {
  /** true when the request is allowed and counted, false when the address exceeded its limit in the current window. */
  allow(clientAddress: string): boolean;
}

export interface RateLimiterOptions {
  limit: number;
  windowMs: number;
  maxClients: number;
}

interface RateWindow {
  windowStart: number;
  count: number;
}

/**
 * Fixed window per client address. The window starts at the first request of an
 * address and lasts `windowMs`. Expired windows are swept on every call. When the
 * table is full of live windows and a new address arrives, the request is denied
 * (fail closed). Only counters are held, never request content.
 */
export function createRateLimiter(clock: Clock, opts: RateLimiterOptions): RateLimiter {
  const { limit, windowMs, maxClients } = opts;
  const windows = new Map<string, RateWindow>();

  return {
    allow(clientAddress: string): boolean {
      const now = clock();

      for (const [addr, w] of windows) {
        if (now - w.windowStart >= windowMs || now < w.windowStart) windows.delete(addr);
      }

      const current = windows.get(clientAddress);
      if (current === undefined) {
        if (windows.size >= maxClients || limit < 1) return false;
        windows.set(clientAddress, { windowStart: now, count: 1 });
        return true;
      }

      if (current.count >= limit) return false;
      current.count += 1;
      return true;
    },
  };
}
