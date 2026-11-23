import { describe, expect, it } from 'vitest';
import { createSecretRegistry, formatResult, formatSummary, gate, writeReport } from './report.js';
import { detail, fix, MESSAGES } from './safe.js';
import type { CheckResult } from './types.js';

const result = (over: Partial<CheckResult> = {}): CheckResult => ({
  id: 'x.y',
  name: 'x.y',
  severity: 'required',
  status: 'ok',
  detail: detail.ok(),
  ...over,
});

describe('report', () => {
  it('prints the Fix_Line directly under the Status_Line, then items', () => {
    const lines = formatResult(
      result({
        status: 'fail',
        detail: detail.fixed('buildMissing'),
        fix: fix('build'),
        items: [detail.fixed('ok')],
      }),
    );
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^FAIL {2}x\.y {2}Build output is missing$/);
    expect(lines[1]).toBe('      fix: Run "pnpm build".');
    expect(lines[2]).toBe('      ok');
  });

  it('counts the summary and ignores SKIP', () => {
    const rs = [result(), result({ status: 'warn' }), result({ status: 'fail' }), result({ status: 'skip' })];
    expect(formatSummary(rs)).toBe('Summary: 1 OK, 1 WARN, 1 FAIL');
  });

  it('hides a detail that holds a registered 8-character window but keeps the status', () => {
    const secrets = createSecretRegistry();
    const value = ['zq', 'Xv', 'Kw', 'Rt', 'Lm', 'Pa'].join('');
    secrets.add(value);
    const out: string[] = [];
    writeReport([result({ status: 'fail', detail: `bad ${value.slice(2, 10)}` as CheckResult['detail'] })], secrets, (l) =>
      out.push(l),
    );
    expect(out[0]).toBe(`FAIL  x.y  ${MESSAGES.hidden}`);
    expect(out[1]).toBe('Summary: 0 OK, 0 WARN, 1 FAIL');
  });

  it('hides secret-shaped text and ignores values shorter than 8 characters', () => {
    const secrets = createSecretRegistry();
    secrets.add('short');
    expect(secrets.windows().size).toBe(0);
    const token = `${'1'.repeat(9)}:${'a'.repeat(35)}`;
    expect(gate([`token ${token}`, 'plain'], secrets)).toEqual([MESSAGES.hidden, 'plain']);
  });
});
