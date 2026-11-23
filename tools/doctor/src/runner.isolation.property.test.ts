// Feature: doctor-command, Property 3: A throwing Check is isolated
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { SharedReads } from './check-context.js';
import type { Ports } from './ports.js';
import { runChecks } from './runner.js';
import { detail } from './safe.js';
import type { Check, CheckContext, Severity } from './types.js';

const ctx: CheckContext<Ports, SharedReads> = {
  root: '/checkout',
  online: false,
  ports: {} as Ports,
  secrets: { add: () => undefined, windows: () => new Set<string>() },
  shared: {} as SharedReads,
};

function okCheck(id: string, severity: Severity): Check {
  return {
    id,
    name: id,
    severity,
    online: false,
    run: async () => ({ status: 'ok', detail: detail.ok() }),
  };
}

function throwingCheck(id: string, severity: Severity, thrown: unknown, sync: boolean): Check {
  return {
    id,
    name: id,
    severity,
    online: false,
    run: sync
      ? () => {
          throw thrown;
        }
      : async () => {
          throw thrown;
        },
  };
}

describe('runner isolation (property)', () => {
  it('a throwing Check yields fail/warn with the fixed message and the others still run', async () => {
    /** **Validates: Requirements 1.10** */
    const severity = fc.constantFrom<Severity>('required', 'warning');
    await fc.assert(
      fc.asyncProperty(
        fc.array(severity, { minLength: 1, maxLength: 8 }),
        fc.nat(),
        severity,
        fc.string({ maxLength: 60 }),
        fc.constantFrom('error', 'string', 'object'),
        fc.boolean(),
        async (others, pos, thrownSeverity, text, shape, sync) => {
          const marker = `SECRET-MARKER-${text}`;
          const thrown: unknown =
            shape === 'error' ? new Error(marker) : shape === 'string' ? marker : { message: marker };
          const index = pos % (others.length + 1);
          const checks: Check[] = others.map((s, i) => okCheck(`ok.${i}`, s));
          checks.splice(index, 0, throwingCheck('throws', thrownSeverity, thrown, sync));

          const results = await runChecks(checks, ctx);

          expect(results).toHaveLength(checks.length);
          results.forEach((r, i) => expect(r.id).toBe(checks[i]!.id));
          const bad = results[index]!;
          expect(bad.status).toBe(thrownSeverity === 'required' ? 'fail' : 'warn');
          expect(bad.detail).toBe(detail.fixed('unexpected'));
          expect(JSON.stringify(bad)).not.toContain(marker);
          results.forEach((r, i) => {
            if (i !== index) expect(r.status).toBe('ok');
          });
        },
      ),
      { numRuns: 100 },
    );
  });
});
