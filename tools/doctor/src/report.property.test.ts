import fc from 'fast-check';
import { describe, it } from 'vitest';
import { createSecretRegistry, writeReport } from './report.js';
import { detail, fix } from './safe.js';
import type { CheckResult, Status } from './types.js';

// Feature: doctor-command, Property 1: Report format
describe('report format property', () => {
  const statusArb = fc.constantFrom<Status>('ok', 'fail', 'warn', 'skip');
  const resultArb: fc.Arbitrary<CheckResult> = fc
    .record({
      name: fc.constantFrom('node.version', 'registry.key', 'wallet.did', 'hooks.set', 'log.last-decisions'),
      severity: fc.constantFrom<'required' | 'warning'>('required', 'warning'),
      status: statusArb,
      withFix: fc.boolean(),
      itemCount: fc.integer({ min: 0, max: 3 }),
    })
    .map(({ name, severity, status, withFix, itemCount }) => ({
      id: name,
      name,
      severity,
      status,
      detail: detail.ok(),
      ...(withFix ? { fix: fix('build') } : {}),
      ...(itemCount > 0 ? { items: Array.from({ length: itemCount }, () => detail.ok()) } : {}),
    }));

  it('prints one Status_Line per result, the Fix_Line right after it, and a matching Summary', () => {
    /** Validates: Requirements 1.4, 1.5, 1.6, 1.11 */
    fc.assert(
      fc.property(fc.array(resultArb, { maxLength: 20 }), (results) => {
        const lines: string[] = [];
        writeReport(results, createSecretRegistry(), (l) => lines.push(l));

        const summary = lines[lines.length - 1];
        const body = lines.slice(0, -1);
        const statusIdx = body
          .map((l, i) => (/^\S/.test(l) ? i : -1))
          .filter((i) => i >= 0);
        if (statusIdx.length !== results.length) return false;

        const labels = { ok: 'OK', fail: 'FAIL', warn: 'WARN', skip: 'SKIP' } as const;
        for (let k = 0; k < results.length; k++) {
          const r = results[k]!;
          const i = statusIdx[k]!;
          if (body[i]!.split(' ')[0] !== labels[r.status]) return false;
          if ((r.status === 'fail' || r.status === 'warn') && r.fix !== undefined) {
            if (body[i + 1] !== `      fix: ${r.fix}`) return false;
          }
        }

        const count = (s: Status): number => results.filter((r) => r.status === s).length;
        return summary === `Summary: ${count('ok')} OK, ${count('warn')} WARN, ${count('fail')} FAIL`;
      }),
      { numRuns: 100 },
    );
  });
});
