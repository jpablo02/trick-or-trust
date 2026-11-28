// live-run-findings, task 1.3 (finding 8): preservation test, observed on the unfixed code.
// Property 3 (Wallet half): for purposes without `[redacted]`, the gate behaves as before. A purpose is
// flagged exactly when it has a hidden character (or escape) or the shortened marker. The oracle below is
// the original rule, kept on purpose.
// **Validates: Requirements 3.8**
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { inspectPurpose, SHORTENED_MARKER } from '@trick-or-trust/guard/wire';
import { canApprove, needsAcknowledgement } from './approval-gate.js';

const RUNS = { numRuns: 100 };

const plain = fc.stringMatching(/^[a-z0-9 .\-:]{0,30}$/);
const purpose = fc.oneof(
  plain,
  plain.map((t) => `${t}\u202E${t}`),
  plain.map((t) => `${t}\u200B`),
  plain.map((t) => `${t}<U+202E>${t}`),
  plain.map((t) => `${t}${SHORTENED_MARKER}${t}`),
  fc.string({ maxLength: 40 }).filter((s) => !s.includes('[redacted]')),
);

describe('Property 3 (preservation): the Wallet gate for purposes without [redacted]', () => {
  it('needsAcknowledgement equals the original shortened-or-hidden rule', () => {
    fc.assert(
      fc.property(purpose, (p) => {
        const i = inspectPurpose(p);
        expect(needsAcknowledgement(i)).toBe(i.shortened || i.hiddenFound);
        expect(i.shortened).toBe(p.includes(SHORTENED_MARKER));
        expect(i.hiddenFound).toBe(/\p{Cf}|<U\+[0-9A-F]{4,6}>/u.test(p));
      }),
      RUNS,
    );
  });

  it('canApprove follows the original rule for any gate state', () => {
    fc.assert(
      fc.property(
        purpose,
        fc.record({
          acknowledged: fc.boolean(),
          audienceKnown: fc.boolean(),
          expired: fc.boolean(),
          decided: fc.boolean(),
          busy: fc.boolean(),
        }),
        (p, g) => {
          const inspection = inspectPurpose(p);
          const flagged = inspection.shortened || inspection.hiddenFound;
          expect(canApprove({ ...g, inspection })).toBe(
            g.audienceKnown && !g.expired && !g.decided && !g.busy && (!flagged || g.acknowledged),
          );
        },
      ),
      RUNS,
    );
  });

  it('a hidden-character purpose still warns and needs the box; a plain one does not', () => {
    const open = { audienceKnown: true, expired: false, decided: false, busy: false } as const;
    const hidden = inspectPurpose('pay\u202Ethis');
    expect(canApprove({ ...open, inspection: hidden, acknowledged: false })).toBe(false);
    expect(canApprove({ ...open, inspection: hidden, acknowledged: true })).toBe(true);
    const clean = inspectPurpose('ls -la');
    expect(canApprove({ ...open, inspection: clean, acknowledged: false })).toBe(true);
  });
});
