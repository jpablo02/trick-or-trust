import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { decideStale, matchCrewApp, type CrewProcess, type StaleResult } from './crew-gateway.js';

const time = fc.integer({ min: 0, max: 2_000_000 });

const crewPath = fc
  .tuple(fc.constantFrom('C:\\Users\\u\\AppData\\Local', 'D:\\x'), fc.constantFrom('Programs\\KiroCrew', 'programs\\kirocrew'), fc.constantFrom('crew.exe', 'node.exe'))
  .map(([root, mid, exe]) => `${root}\\${mid}\\${exe}`);
const otherPath = fc
  .tuple(fc.constantFrom('C:\\Windows', 'C:\\Programs\\Other', 'D:\\KiroCrew'), fc.constantFrom('kirocrew.exe', 'crew.exe', 'node.exe'))
  .map(([dir, exe]) => `${dir}\\${exe}`);

const proc = fc.record({
  exePath: fc.oneof(crewPath, otherPath),
  startedAtMs: time,
});

// Feature: doctor-command, Property 20: Stale-hooks decision
describe('decideStale property', () => {
  it('follows the pid/start rule, falls back to Crew app processes only, and never fails', () => {
    /**
     * **Validates: Requirements 9.12, 9.13, 9.14, 9.15, 9.16**
     */
    fc.assert(
      fc.property(
        fc.option(time, { nil: undefined }),
        fc.option(fc.integer({ min: 1, max: 99999 }), { nil: undefined }),
        fc.option(time, { nil: undefined }),
        fc.constantFrom(true, false, undefined),
        fc.array(proc, { maxLength: 6 }),
        (hooksMtimeMs, pid, startMs, pidAlive, procs: CrewProcess[]) => {
          const log = {
            ...(pid !== undefined ? { pid } : {}),
            ...(startMs !== undefined ? { startMs } : {}),
          };
          const result: StaleResult = decideStale({
            hooksMtimeMs,
            log,
            pidAlive,
            crewAppStarts: matchCrewApp(procs),
          });

          expect(['ok', 'warn', 'skip']).toContain(result);

          let expected: StaleResult;
          if (hooksMtimeMs === undefined) {
            expected = 'skip';
          } else if (pid !== undefined && startMs !== undefined) {
            expected = pidAlive !== true ? 'skip' : hooksMtimeMs > startMs ? 'warn' : 'ok';
          } else {
            const starts = procs
              .filter((p) => p.exePath.toLowerCase().includes('\\programs\\kirocrew\\'))
              .map((p) => p.startedAtMs);
            expected = starts.length === 0 ? 'skip' : hooksMtimeMs > Math.min(...starts) ? 'warn' : 'ok';
          }
          expect(result).toBe(expected);
        },
      ),
      { numRuns: 200 },
    );
  });
});
