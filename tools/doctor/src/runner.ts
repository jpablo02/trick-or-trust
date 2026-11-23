/**
 * Runner: runs the Checks in order, turns throws into results, computes the exit code.
 * No I/O here; Checks do their own reads through injected ports.
 */
import type { SharedReads } from './check-context.js';
import type { Ports } from './ports.js';
import { detail, fix } from './safe.js';
import type { Check, CheckContext, CheckOutcome, CheckResult, Severity, Status } from './types.js';

const ALLOWED: Readonly<Record<Severity, ReadonlySet<Status>>> = {
  required: new Set<Status>(['ok', 'fail', 'skip']),
  warning: new Set<Status>(['ok', 'warn', 'skip']),
};

function result(check: Check, outcome: CheckOutcome): CheckResult {
  return { ...outcome, id: check.id, name: check.name, severity: check.severity };
}

/** A status that the severity does not allow becomes `fail` (fail closed). */
function normalize(check: Check, outcome: CheckOutcome): CheckOutcome {
  const status: unknown = (outcome as { status?: unknown } | undefined)?.status;
  if (typeof status === 'string' && ALLOWED[check.severity].has(status as Status)) return outcome;
  return { status: 'fail', detail: detail.fixed('unexpected') };
}

export async function runChecks(
  checks: readonly Check[],
  ctx: CheckContext<Ports, SharedReads>,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const check of checks) {
    if (check.online && !ctx.online) {
      results.push(
        result(check, { status: 'skip', detail: detail.fixed('notChecked'), fix: fix('runOnline') }),
      );
      continue;
    }
    try {
      const outcome = await check.run(ctx);
      results.push(result(check, normalize(check, outcome)));
    } catch {
      // The exception text is never kept: it could carry a secret.
      results.push(
        result(check, {
          status: check.severity === 'required' ? 'fail' : 'warn',
          detail: detail.fixed('unexpected'),
        }),
      );
    }
  }
  return results;
}

/** 0 if and only if no required result has status `fail`. */
export function exitCode(results: readonly CheckResult[]): 0 | 1 {
  return results.some((r) => r.severity === 'required' && r.status === 'fail') ? 1 : 0;
}

export function summarize(results: readonly CheckResult[]): { ok: number; warn: number; fail: number } {
  const counts = { ok: 0, warn: 0, fail: 0 };
  for (const r of results) {
    if (r.status === 'ok') counts.ok += 1;
    else if (r.status === 'warn') counts.warn += 1;
    else if (r.status === 'fail') counts.fail += 1;
  }
  return counts;
}
