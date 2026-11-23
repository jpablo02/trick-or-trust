import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseArgs } from './args.js';

describe('parseArgs properties', () => {
  // Feature: doctor-command, Property 4: Unknown options are rejected and not echoed
  it('rejects any argument list with a string other than --online and never echoes it', () => {
    // **Validates: Requirements 1.13**
    const unknown = fc.string().map((s) => `--unknown-${s}`);
    const known = fc.constant('--online');
    fc.assert(
      fc.property(
        fc.array(known, { maxLength: 3 }),
        unknown,
        fc.array(fc.oneof(known, unknown), { maxLength: 3 }),
        (before, bad, after) => {
          const result = parseArgs([...before, bad, ...after]);
          expect(result).toEqual({ usage: true });
          expect(JSON.stringify(result)).not.toContain(bad);
          const values: unknown[] = Object.values(result);
          expect(values.some((v) => typeof v === 'string' && v.includes(bad))).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });
});
