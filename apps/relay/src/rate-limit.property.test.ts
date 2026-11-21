import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createApp } from './app.js';
import type { Config } from './config.js';
import { RATE_WINDOW_MS } from './constants.js';
import { createRateLimiter } from './limits.js';

// Feature: guard, Property 7: Rate limit admits exactly the configured count per window
// **Validates: Requirements 5.3**

const START = 5_000_000;

const address = fc.stringMatching(/^[0-9a-f]{1,12}$/);

describe('rate limit (Property 7)', () => {
  it('limiter admits exactly min(N, L) per window, reports the seconds left, isolates addresses and resets', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000 }),
        fc.integer({ min: 1, max: 12_000 }),
        fc.tuple(address, address).filter(([a, b]) => a !== b),
        fc.integer({ min: 0, max: RATE_WINDOW_MS - 1 }),
        (limit, n, [addr, other], offsetMs) => {
          const limiter = createRateLimiter(limit);
          // All N requests land inside one window: the first opens it at START,
          // the rest arrive at START + offsetMs (< 60 s).
          let admitted = 0;
          let rejected = 0;
          for (let i = 0; i < n; i++) {
            const now = i === 0 ? START : START + offsetMs;
            const d = limiter.check(addr, now);
            if (d.allowed) admitted += 1;
            else {
              rejected += 1;
              const expected = Math.max(1, Math.ceil((RATE_WINDOW_MS - (now - START)) / 1000));
              expect(d.retryAfterSeconds).toBe(expected);
            }
          }
          expect(admitted).toBe(Math.min(n, limit));
          expect(rejected).toBe(n - admitted);

          // Another address is unaffected, even when the first is exhausted.
          expect(limiter.check(other, START + offsetMs)).toEqual({ allowed: true });

          // Still inside the window: exhausted address stays blocked.
          if (n >= limit) expect(limiter.check(addr, START + RATE_WINDOW_MS - 1).allowed).toBe(false);

          // Window ends: the counter resets and exactly min(N, L) are admitted again.
          let again = 0;
          for (let i = 0; i < n; i++) if (limiter.check(addr, START + RATE_WINDOW_MS).allowed) again += 1;
          expect(again).toBe(Math.min(n, limit));
        },
      ),
      { numRuns: 100 },
    );
  });

  it('the app processes exactly min(N, L) requests, answers 429 with Retry-After and resets', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 25 }),
        fc.integer({ min: 1, max: 40 }),
        fc.integer({ min: 0, max: RATE_WINDOW_MS - 1 }),
        async (limit, n, offsetMs) => {
          let now = START;
          let who = 'a';
          const config: Config = {
            port: 1,
            allowedOrigins: [],
            rateLimitPerMinute: limit,
            maxChallenges: 1000,
            maxPolls: 200,
          };
          const app = createApp({
            config,
            clock: () => now,
            random: (len) => new Uint8Array(len),
            clientAddress: () => who,
          });
          const hit = () => app.request(`/v1/challenges/${'A'.repeat(43)}`, { method: 'GET' });

          let processed = 0;
          for (let i = 0; i < n; i++) {
            now = i === 0 ? START : START + offsetMs;
            const res = await hit();
            if (res.status === 429) {
              expect(res.headers.get('Retry-After')).toBe(
                String(Math.max(1, Math.ceil((RATE_WINDOW_MS - (now - START)) / 1000))),
              );
            } else {
              expect(res.status).toBe(404);
              processed += 1;
            }
          }
          expect(processed).toBe(Math.min(n, limit));

          // Another address is unaffected.
          who = 'b';
          expect((await hit()).status).toBe(404);

          // After the window ends the first address is admitted again.
          who = 'a';
          now = START + RATE_WINDOW_MS;
          expect((await hit()).status).toBe(404);
        },
      ),
      { numRuns: 100 },
    );
  });
});
