import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { firstFailure } from './precedence.js';
import { RUNS } from './testing/config.js';
import type { FailureReason } from './types.js';

const PERSON_ORDER = [
  'invalid_input',
  'invalid_signature',
  'untrusted_issuer',
  'expired',
  'revocation_unavailable',
  'revoked',
] as const satisfies readonly FailureReason[];

const CHAIN_ORDER = [
  'invalid_input',
  'invalid_signature',
  'expired',
  'revocation_unavailable',
  'revoked',
] as const satisfies readonly FailureReason[];

/** Independent reference model: scan the order, pick the earliest reason in the fault set. */
function model<R extends FailureReason>(order: readonly R[], faults: ReadonlySet<R>): R | undefined {
  return order.find((r) => faults.has(r));
}

function faultSubset<R extends FailureReason>(order: readonly R[]) {
  return fc.subarray([...order]).map((s) => new Set<R>(s));
}

function checksFor<R extends FailureReason>(
  order: readonly R[],
  faults: ReadonlySet<R>,
  lazy: boolean,
): Partial<Record<R, boolean | (() => boolean)>> {
  const checks: Partial<Record<R, boolean | (() => boolean)>> = {};
  for (const r of order) {
    const passed = !faults.has(r);
    checks[r] = lazy ? () => passed : passed;
  }
  return checks;
}

describe('firstFailure precedence', () => {
  // Feature: seal, Property 5: Failure reason follows the fixed precedence
  // **Validates: Requirements 3.15, 4.12**
  const cases = [
    ['person order', PERSON_ORDER],
    ['binding/mandate order', CHAIN_ORDER],
  ] as const;

  for (const [name, order] of cases) {
    it(`${name}: returns exactly the earliest applicable fault`, () => {
      fc.assert(
        fc.property(faultSubset(order as readonly FailureReason[]), fc.boolean(), (faults, lazy) => {
          const result = firstFailure(checksFor(order as readonly FailureReason[], faults, lazy), order);
          expect(result).toBe(model(order as readonly FailureReason[], faults));
        }),
        { numRuns: RUNS },
      );
    });

    it(`${name}: returns undefined when no fault applies and ignores reasons outside the order`, () => {
      fc.assert(
        fc.property(faultSubset(order as readonly FailureReason[]), (faults) => {
          const checks = {
            ...checksFor(order as readonly FailureReason[], new Set<FailureReason>(), false),
            action_not_allowed: false,
          };
          expect(firstFailure(checks, order as readonly FailureReason[])).toBeUndefined();
          void faults;
        }),
        { numRuns: RUNS },
      );
    });
  }
});
