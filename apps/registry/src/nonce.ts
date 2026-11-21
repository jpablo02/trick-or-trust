import type { Handler } from 'hono';
import { NONCE_TTL_MS } from './constants.js';
import type { Deps } from './deps.js';
import { errorBody, randomToken } from './errors.js';

type RouteFn = (method: 'GET' | 'POST', path: string, handler: Handler) => void;

/** POST /nonce: unauthenticated, rate limited per client address, fail closed. */
export function registerNonceRoute(route: RouteFn, deps: Deps): void {
  const { clock, random, store, rateLimiter, clientAddress } = deps;

  route('POST', '/nonce', async (c) => {
    c.header('Cache-Control', 'no-store');

    // Limiter first: a limited request stores nothing.
    if (!rateLimiter.allow(clientAddress(c))) {
      c.header('Retry-After', '60');
      return c.json(errorBody('too_many_requests', 'Too many nonce requests. Try again later.'), 429);
    }

    const nonce = randomToken(random);
    try {
      await store.putNonce({ nonce, expiresAt: clock() + NONCE_TTL_MS });
    } catch {
      return c.json(errorBody('temporarily_unavailable', 'The service is busy. Try again later.'), 503);
    }
    return c.json({ c_nonce: nonce }, 200);
  });
}
