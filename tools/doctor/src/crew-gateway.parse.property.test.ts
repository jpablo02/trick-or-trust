// Feature: doctor-command, Property 18: Gateway log parsing
// **Validates: Requirements 9.11, 9.16, 9.17**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseGatewayLog } from './crew-gateway.js';

const pad = (n: number): string => String(n).padStart(2, '0');

interface Entry {
  readonly kind: 'marker' | 'plain';
  readonly pid: number;
  readonly h: number;
  readonly m: number;
  readonly s: number;
  readonly msg: string;
}

const msgArb = fc.stringMatching(/^[a-z ]{0,20}$/).map((s) => `zq-${s}`);
const entryArb: fc.Arbitrary<Entry> = fc.record({
  kind: fc.constantFrom('marker', 'marker', 'plain'),
  pid: fc.integer({ min: 1, max: 5 }).map((n) => n * 1111),
  h: fc.integer({ min: 0, max: 29 }),
  m: fc.integer({ min: 0, max: 79 }),
  s: fc.integer({ min: 0, max: 79 }),
  msg: msgArb,
});

function render(e: Entry): string {
  const time = `${pad(e.h)}:${pad(e.m)}:${pad(e.s)}`;
  return e.kind === 'marker'
    ? `${time} INFO gateway [PID ${e.pid}]: ${e.msg}`
    : `${time} INFO gateway: ${e.msg}`;
}

const valid = (e: Entry): boolean => e.h <= 23 && e.m <= 59 && e.s <= 59;

describe('parseGatewayLog', () => {
  it('returns last marker pid, first-line time of that pid, and no message text', () => {
    fc.assert(
      fc.property(fc.array(entryArb, { maxLength: 25 }), (entries) => {
        const result = parseGatewayLog(entries.map(render).join('\n'), false);
        const markers = entries.filter((e) => e.kind === 'marker');
        const last = markers[markers.length - 1];
        if (last === undefined) {
          expect(result).toEqual({});
          return;
        }
        expect(result.pid).toBe(last.pid);
        const first = markers.find((e) => e.pid === last.pid);
        if (first !== undefined && valid(first)) {
          expect(result.startTime).toEqual({ h: first.h, m: first.m, s: first.s });
        } else {
          expect(result.startTime).toBeUndefined();
        }
        expect(JSON.stringify(result)).not.toContain('zq-');
        expect(Object.keys(result).every((k) => k === 'pid' || k === 'startTime')).toBe(true);
      }),
      { numRuns: 200 },
    );
  });
});
