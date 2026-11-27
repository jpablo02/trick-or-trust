import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { authorize } from './limits.js';
import { RUNS } from './testing/config.js';
import type { ActionRequest, FailureReason, ActionMandateLimits } from './types.js';

const MIN = 60_000;

/** Reference model: the list of violated constraints, in precedence order. */
function violations(req: ActionRequest, lim: ActionMandateLimits): FailureReason[] {
  const out: FailureReason[] = [];
  if (req.action !== lim.action) out.push('action_not_allowed');
  if (req.counterparty !== lim.counterparty) out.push('counterparty_not_allowed');
  if (!Number.isInteger(req.durationMinutes) || req.durationMinutes < 1 || req.durationMinutes > lim.maxDurationMinutes) {
    out.push('duration_exceeded');
  }
  const end = req.start + req.durationMinutes * MIN;
  if (req.start < lim.notBefore || end > lim.notAfter) out.push('outside_date_range');
  return out;
}

function referenceAuthorize(req: ActionRequest, lim: ActionMandateLimits): { ok: true } | { ok: false; reason: FailureReason } {
  // Non-finite durations are malformed input, not a limit violation.
  if (!Number.isFinite(req.durationMinutes)) return { ok: false, reason: 'invalid_input' };
  const v = violations(req, lim);
  return v.length === 0 ? { ok: true } : { ok: false, reason: v[0]! };
}

const arbName = fc.constantFrom('book', 'buy', 'send', 'a', 'x'.repeat(256));

const arbLimits: fc.Arbitrary<ActionMandateLimits> = fc
  .record({
    action: arbName,
    counterparty: fc.constantFrom('clinic', 'shop', 'b', 'y'.repeat(256)),
    maxDurationMinutes: fc.oneof(fc.constantFrom(1, 2, 60, 1440), fc.integer({ min: 1, max: 1440 })),
    notBefore: fc.integer({ min: 0, max: 4_000_000_000_000 }),
    spanMinutes: fc.oneof(fc.constantFrom(0, 1, 60, 1440), fc.integer({ min: 0, max: 100_000 })),
  })
  .map(({ spanMinutes, ...rest }) => ({ ...rest, notAfter: rest.notBefore + spanMinutes * MIN }));

/** Request generator biased to boundaries: exactly on and 1 ms / 1 minute beyond each limit. */
function arbRequestFor(lim: ActionMandateLimits): fc.Arbitrary<ActionRequest> {
  const arbDuration = fc.oneof(
    fc.constantFrom(
      1,
      0,
      -1,
      lim.maxDurationMinutes,
      lim.maxDurationMinutes + 1,
      lim.maxDurationMinutes - 1,
      1.5,
      Number.NaN,
      Infinity,
    ),
    fc.integer({ min: -5, max: 2000 }),
  );
  return fc
    .record({
      action: fc.oneof({ arbitrary: fc.constant(lim.action), weight: 3 }, fc.constantFrom('book', 'buy', 'other', lim.action + 'x')),
      counterparty: fc.oneof(
        { arbitrary: fc.constant(lim.counterparty), weight: 3 },
        fc.constantFrom('clinic', 'shop', 'other', lim.counterparty + 'x'),
      ),
      durationMinutes: arbDuration,
      startMode: fc.constantFrom('free', 'startEdge', 'endEdge'),
      delta: fc.constantFrom(0, 1, -1, MIN, -MIN),
      free: fc.integer({ min: 0, max: 4_100_000_000_000 }),
    })
    .map(({ startMode, delta, free, ...r }) => {
      let start = free;
      if (startMode === 'startEdge') start = lim.notBefore + delta;
      else if (startMode === 'endEdge' && Number.isFinite(r.durationMinutes)) {
        start = Math.round(lim.notAfter - r.durationMinutes * MIN) + delta;
      }
      return { ...r, start };
    });
}

const arbCase = arbLimits.chain((lim) => arbRequestFor(lim).map((req) => ({ lim, req })));

describe('limits properties', () => {
  // Feature: seal, Property 8: Authorization holds if and only if every limit holds
  // **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.8, 6.9, 12.5**
  it('Property 8: authorized iff every limit holds (matches reference predicate)', () => {
    fc.assert(
      fc.property(arbCase, ({ lim, req }) => {
        const actual = authorize(req, lim);
        const expected = referenceAuthorize(req, lim);
        expect(actual.ok).toBe(expected.ok);
        if (actual.ok) expect(actual.value).toEqual(lim);
        else expect(actual.reason).toBe((expected as { reason: FailureReason }).reason);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 8: Authorization holds if and only if every limit holds
  // **Validates: Requirements 6.1, 6.6, 6.8, 6.9, 12.5**
  it('Property 8: exact boundaries are authorized, 1 ms / 1 minute beyond are denied', () => {
    fc.assert(
      fc.property(
        arbLimits.filter((l) => l.notAfter - l.notBefore >= MIN),
        fc.integer({ min: 1, max: 1440 }),
        (lim, d) => {
          const dur = Math.min(d, lim.maxDurationMinutes, (lim.notAfter - lim.notBefore) / MIN);
          const base = { action: lim.action, counterparty: lim.counterparty, durationMinutes: dur };
          const atStart = { ...base, start: lim.notBefore };
          const atEnd = { ...base, start: lim.notAfter - dur * MIN };
          expect(authorize(atStart, lim).ok).toBe(true);
          expect(authorize(atEnd, lim).ok).toBe(true);
          for (const delta of [1, MIN]) {
            const early = authorize({ ...base, start: lim.notBefore - delta }, lim);
            expect(early).toEqual({ ok: false, reason: 'outside_date_range' });
            const late = authorize({ ...base, start: lim.notAfter - dur * MIN + delta }, lim);
            expect(late).toEqual({ ok: false, reason: 'outside_date_range' });
          }
          const tooLong = authorize({ ...base, durationMinutes: lim.maxDurationMinutes + 1, start: lim.notBefore }, lim);
          expect(tooLong).toEqual({ ok: false, reason: 'duration_exceeded' });
          expect(authorize({ ...base, durationMinutes: 0, start: lim.notBefore }, lim)).toEqual({
            ok: false,
            reason: 'duration_exceeded',
          });
        },
      ),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 5: Failure reason follows the fixed precedence (limits order part)
  // **Validates: Requirements 6.7**
  it('Property 5: denial reason is the first violated constraint in the fixed order', () => {
    const order: FailureReason[] = ['action_not_allowed', 'counterparty_not_allowed', 'duration_exceeded', 'outside_date_range'];
    fc.assert(
      fc.property(
        arbLimits,
        fc.record({
          badAction: fc.boolean(),
          badCounterparty: fc.boolean(),
          badDuration: fc.boolean(),
          badDate: fc.boolean(),
          dateBeyond: fc.constantFrom(1, MIN),
        }),
        (lim, f) => {
          const dur = f.badDuration ? lim.maxDurationMinutes + 1 : 1;
          const req: ActionRequest = {
            action: f.badAction ? lim.action + 'x' : lim.action,
            counterparty: f.badCounterparty ? lim.counterparty + 'x' : lim.counterparty,
            durationMinutes: dur,
            start: f.badDate ? lim.notBefore - f.dateBeyond : lim.notBefore,
          };
          // When duration is valid and date is good, the window may still overflow notAfter; use the reference.
          const expected = referenceAuthorize(req, lim);
          const actual = authorize(req, lim);
          expect(actual.ok).toBe(expected.ok);
          if (!actual.ok) {
            expect(actual.reason).toBe((expected as { reason: FailureReason }).reason);
            const flags = [f.badAction, f.badCounterparty, f.badDuration, f.badDate];
            const firstInjected = order[flags.findIndex(Boolean)];
            if (flags.some(Boolean)) {
              // The reported reason is never later than the earliest injected fault.
              expect(order.indexOf(actual.reason)).toBeLessThanOrEqual(order.indexOf(firstInjected!));
            }
          }
        },
      ),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 5: Failure reason follows the fixed precedence (limits order part)
  // **Validates: Requirements 6.7**
  it('Property 5: invalid input outranks every limit violation', () => {
    fc.assert(
      fc.property(
        arbLimits,
        fc.constantFrom<unknown>(null, undefined, 'x', 42, [], { action: 1 }),
        (lim, junk) => {
          expect(authorize(junk, lim)).toEqual({ ok: false, reason: 'invalid_input' });
          expect(authorize({ action: 'zzz', counterparty: 'zzz', start: 0, durationMinutes: 99999 }, junk)).toEqual({
            ok: false,
            reason: 'invalid_input',
          });
          // Non-integer start is invalid input even when the action also mismatches.
          expect(authorize({ action: lim.action + 'x', counterparty: 'q', start: 1.5, durationMinutes: 1 }, lim)).toEqual({
            ok: false,
            reason: 'invalid_input',
          });
        },
      ),
      { numRuns: RUNS },
    );
  });
});
