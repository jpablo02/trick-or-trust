import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { resolveGatewayStart } from './crew-gateway.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// Feature: doctor-command, Property 19: Gateway start date resolution
describe('resolveGatewayStart property', () => {
  it('returns the given time of day, not after the modification time and less than a local day (24h plus DST slack) before it', () => {
    /**
     * **Validates: Requirements 9.11**
     */
    fc.assert(
      fc.property(
        fc.record({
          h: fc.integer({ min: 0, max: 23 }),
          m: fc.integer({ min: 0, max: 59 }),
          s: fc.integer({ min: 0, max: 59 }),
        }),
        fc.integer({ min: Date.UTC(2020, 0, 2), max: Date.UTC(2035, 0, 1) }),
        (t, mtimeMs) => {
          const result = resolveGatewayStart(t, mtimeMs);
          const d = new Date(result);
          expect(d.getHours()).toBe(t.h);
          expect(d.getMinutes()).toBe(t.m);
          expect(d.getSeconds()).toBe(t.s);
          expect(result).toBeLessThanOrEqual(mtimeMs);
          // DST-safe: a local day may be 23 to 25 hours long.
          expect(mtimeMs - result).toBeLessThan(DAY_MS + HOUR_MS);
        },
      ),
      { numRuns: 200 },
    );
  });
});
