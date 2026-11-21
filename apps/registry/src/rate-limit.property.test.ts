import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createRateLimiter } from './rate-limit.js';

// Feature: registry, Property 16: Nonce endpoint limits fail closed (limiter part)
// **Validates: Requirements 6.8**

const addr = fc.string({ minLength: 1, maxLength: 12 });
const opts = fc.record({
  limit: fc.integer({ min: 1, max: 20 }),
  windowMs: fc.integer({ min: 1, max: 120_000 }),
});

describe('Property 16: rate limiter fails closed', () => {
  it('allows at most L per address per window, isolates addresses, and resets after the window', () => {
    fc.assert(
      fc.property(
        opts,
        fc.uniqueArray(addr, { minLength: 2, maxLength: 5 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 1, max: 30 }),
        ({ limit, windowMs }, addrs, start, extra) => {
          let now = start;
          const rl = createRateLimiter(() => now, { limit, windowMs, maxClients: 100 });
          const [a, ...others] = addrs as [string, ...string[]];

          let allowed = 0;
          for (let i = 0; i < limit + extra; i++) if (rl.allow(a)) allowed++;
          expect(allowed).toBe(limit);

          // other addresses unaffected by a's exhaustion
          for (const o of others) expect(rl.allow(o)).toBe(true);

          // still denied just before the window ends
          now = start + windowMs - 1;
          expect(rl.allow(a)).toBe(false);

          // allowed again after the window
          now = start + windowMs;
          let again = 0;
          for (let i = 0; i < limit + extra; i++) if (rl.allow(a)) again++;
          expect(again).toBe(limit);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('denies new addresses when the table is full of live windows, but not known ones, and recovers after expiry', () => {
    fc.assert(
      fc.property(
        opts,
        fc.integer({ min: 1, max: 8 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        ({ limit, windowMs }, maxClients, start) => {
          let now = start;
          const rl = createRateLimiter(() => now, { limit, windowMs, maxClients });
          for (let i = 0; i < maxClients; i++) expect(rl.allow(`known-${i}`)).toBe(true);

          expect(rl.allow('newcomer')).toBe(false);
          expect(rl.allow('newcomer')).toBe(false);
          if (limit > 1) expect(rl.allow('known-0')).toBe(true);

          now = start + windowMs;
          expect(rl.allow('newcomer')).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });
});
