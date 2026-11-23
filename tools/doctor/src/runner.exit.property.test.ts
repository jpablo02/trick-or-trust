import fc from 'fast-check';
import { describe, it } from 'vitest';
import { exitCode } from './runner.js';
import type { CheckResult } from './types.js';

// Feature: doctor-command, Property 2: Exit code rule
describe('runner exit code', () => {
  it('Property 2: exit 0 iff no required result is fail', () => {
    // **Validates: Requirements 1.7, 1.8, 1.9, 15.4**
    const resultArb = fc.record({
      id: fc.string({ minLength: 1, maxLength: 8 }),
      name: fc.string({ maxLength: 12 }),
      severity: fc.constantFrom('required', 'warning'),
      status: fc.constantFrom('ok', 'warn', 'fail', 'skip'),
    });
    fc.assert(
      fc.property(fc.array(resultArb, { maxLength: 20 }), (items) => {
        const results = items as unknown as CheckResult[];
        const anyRequiredFail = items.some((r) => r.severity === 'required' && r.status === 'fail');
        return exitCode(results) === (anyRequiredFail ? 1 : 0);
      }),
      { numRuns: 200 },
    );
  });
});
