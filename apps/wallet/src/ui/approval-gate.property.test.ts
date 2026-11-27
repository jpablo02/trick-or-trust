import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { RelayErrorCode } from '../flows/relay.js';
import { inspectPurpose, SHORTENED_MARKER } from '@trick-or-trust/guard/wire';
import { canApprove, canDeny, deliveryView, needsAcknowledgement } from './approval-gate.js';

const RUNS = { numRuns: 100 };

// live-run-findings, task 1.2 (finding 8): exploration test, bug condition.
// Property 2 (Wallet half): a purpose with `[redacted]`, a hidden character or the shortened marker needs
// the acknowledgement. Approve stays disabled until the box is ticked. EXPECTED TO FAIL on unfixed code:
// `[redacted]` is not flagged, so `canApprove` is true with `acknowledged = false`.
// **Validates: Requirements 1.8, 2.8, 2.11**
const base = fc.stringMatching(/^[a-z0-9 .\-]{0,30}$/);
const flaggedPurpose = fc.oneof(
  base.map((t) => `${t} [redacted] ${t}`),
  base.map((t) => `${t}\u202E${t}`),
  base.map((t) => `${t}${SHORTENED_MARKER}${t}`),
);
const openGate = { audienceKnown: true, expired: false, decided: false, busy: false } as const;

describe('Property 2 (bug condition): the Wallet warns on any flagged purpose', () => {
  it('a flagged purpose needs the acknowledgement; Approve opens only after the box is ticked', () => {
    fc.assert(
      fc.property(flaggedPurpose, (purpose) => {
        const inspection = inspectPurpose(purpose);
        expect(needsAcknowledgement(inspection)).toBe(true);
        expect(canApprove({ ...openGate, inspection, acknowledged: false })).toBe(false);
        expect(canApprove({ ...openGate, inspection, acknowledged: true })).toBe(true);
      }),
      RUNS,
    );
  });

  it('inspectPurpose reports redactedFound for a purpose that holds [redacted]', () => {
    expect(inspectPurpose('ttt-pay --max-amount [redacted]0000')).toMatchObject({ redactedFound: true });
    expect(inspectPurpose('ttt-pay --max-amount 10000')).toMatchObject({ redactedFound: false });
  });
});

const codes: RelayErrorCode[] = [
  'host_not_allowed',
  'unreachable',
  'rejected',
  'malformed',
  'not_found',
  'server_error',
];

describe('approval gate properties', () => {
  // Feature: wallet-approval-flow-ux, Property 12: Approve is gated on the acknowledgement for a flagged purpose
  // **Validates: Requirements 4.6, 4.7, 7.10, 7.13, 7.15, 16.20**
  it('Property 12: canApprove is true iff audience known, not expired, not decided, not busy and acknowledged when flagged', () => {
    fc.assert(
      fc.property(
        fc.record({
          inspection: fc.record({ shortened: fc.boolean(), hiddenFound: fc.boolean(), redactedFound: fc.boolean() }),
          acknowledged: fc.boolean(),
          audienceKnown: fc.boolean(),
          expired: fc.boolean(),
          decided: fc.boolean(),
          busy: fc.boolean(),
        }),
        (g) => {
          const flagged = g.inspection.shortened || g.inspection.hiddenFound || g.inspection.redactedFound;
          expect(needsAcknowledgement(g.inspection)).toBe(flagged);
          expect(canApprove(g)).toBe(
            g.audienceKnown && !g.expired && !g.decided && !g.busy && (!flagged || g.acknowledged),
          );
          // Deny never depends on the acknowledgement.
          const flipped = { ...g, acknowledged: !g.acknowledged };
          expect(canDeny(g)).toBe(canDeny(flipped));
          expect(canDeny(g)).toBe(!g.expired && !g.decided && !g.busy);
        },
      ),
      RUNS,
    );
  });

  it('Property 12: for a flagged purpose, the last toggle decides Approve', () => {
    fc.assert(
      fc.property(
        fc
          .record({ shortened: fc.boolean(), hiddenFound: fc.boolean(), redactedFound: fc.boolean() })
          .filter((i) => i.shortened || i.hiddenFound || i.redactedFound),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 20 }),
        (inspection, toggles) => {
          let acknowledged = false;
          for (const t of toggles) acknowledged = t;
          const g = {
            inspection,
            acknowledged,
            audienceKnown: true,
            expired: false,
            decided: false,
            busy: false,
          };
          expect(canApprove(g)).toBe(toggles[toggles.length - 1]);
          expect(canDeny(g)).toBe(true);
        },
      ),
      RUNS,
    );
  });

  // Feature: wallet-approval-flow-ux, Property 19: Retry is gated by failure kind and expiry
  // **Validates: Requirements 4.11, 4.12, 16.21**
  it('Property 19: deliveryView is retryable iff transient code and now < expiresAt', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...codes),
        fc.integer({ min: 0, max: 2_000_000_000 }),
        fc.integer({ min: 0, max: 2_000_000_000 }),
        (code, now, expiresAt) => {
          const view = deliveryView(code, now, expiresAt);
          const transient = code === 'unreachable' || code === 'server_error';
          expect(view.kind === 'retryable').toBe(transient && now < expiresAt);
          if (code === 'not_found') expect(view.kind).toBe('not_found');
          else if (transient) expect(view.kind).toBe(now < expiresAt ? 'retryable' : 'expired');
          else expect(view.kind).toBe('not_delivered');
        },
      ),
      RUNS,
    );
  });
});
