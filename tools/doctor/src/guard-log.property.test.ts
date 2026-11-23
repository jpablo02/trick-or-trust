// Feature: doctor-command, Property 7: Last decisions reader
import fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { readLastDecisions } from './guard-log.js';
import { detail } from './safe.js';

const SAFE_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_@./*-'.split('');
const SAFE_NAME = /^[A-Za-z0-9_@./*-]{1,40}$/;
const HEX_40 = /^[0-9a-f]{40}$/i;

interface Entry {
  readonly at: number;
  readonly decision: 'allow' | 'deny';
  readonly tool: string;
  readonly challengeId: string;
  readonly reason: string;
}

const entryArb: fc.Arbitrary<Entry> = fc.record({
  at: fc.integer({ min: 0, max: 2_000_000_000_000 }),
  decision: fc.constantFrom('allow' as const, 'deny' as const),
  tool: fc.oneof(
    fc.string({ unit: fc.constantFrom(...SAFE_CHARS), minLength: 1, maxLength: 40 }),
    fc.string({ unit: fc.constantFrom(...SAFE_CHARS), minLength: 41, maxLength: 60 }),
    fc.string({ maxLength: 50 }),
  ),
  // '#' and spaces are outside the safe name set, so these markers cannot appear in a rendered tool.
  challengeId: fc.string({ unit: fc.constantFrom(...'0123456789abcdef'.split('')), minLength: 8, maxLength: 16 }).map((h) => `chal#${h}`),
  reason: fc.string({ unit: fc.constantFrom(...'0123456789abcdef'.split('')), minLength: 8, maxLength: 16 }).map((h) => `why ${h}`),
});

const malformedArb: fc.Arbitrary<string> = fc.oneof(
  fc.constant('not json at all'),
  fc.constant('{"at": 1, "decision": "allow"'),
  fc.constant('[1,2,3]'),
  fc.constant('null'),
  fc.constant('{"at":"1","decision":"allow","tool":"a"}'),
  fc.constant('{"at":1,"decision":"maybe","tool":"a"}'),
  fc.constant('{"at":1,"decision":"deny","tool":5}'),
  fc.constant('{"at":1,"decision":"deny"}'),
  fc.constant('{"at":-5,"decision":"deny","tool":"a"}'),
  fc.string({ maxLength: 30 }).filter((s) => !s.includes('\n') && !s.includes('{')),
);

type Line = { readonly kind: 'good'; readonly entry: Entry } | { readonly kind: 'bad'; readonly text: string };

const lineArb: fc.Arbitrary<Line> = fc.oneof(
  entryArb.map((entry): Line => ({ kind: 'good', entry })),
  malformedArb.map((text): Line => ({ kind: 'bad', text })),
);

const expectedTool = (tool: string): string =>
  SAFE_NAME.test(tool) && !HEX_40.test(tool) ? tool : '<other>';

describe('guard-log property', () => {
  // **Validates: Requirements 2.7, 11.2, 11.3, 11.5, 11.6**
  it('Property 7: last decisions reader', () => {
    fc.assert(
      fc.property(
        fc.array(lineArb, { maxLength: 12 }),
        fc.option(entryArb, { nil: undefined }),
        fc.boolean(),
        fc.integer({ min: 1, max: 5 }),
        (lines, cutSource, truncated, count) => {
          const rendered = lines.map((l) => (l.kind === 'good' ? JSON.stringify(l.entry) : l.text));
          const all: string[] = [];
          // A cut first line is only present when the tail is truncated; it never parses.
          if (truncated) all.push(JSON.stringify(cutSource ?? 'x').slice(1, 40));
          all.push(...rendered);
          const text = all.join('\n');

          const result = readLastDecisions({ text, truncated }, count);

          const good = lines.flatMap((l) => (l.kind === 'good' ? [l.entry] : []));
          const expected = good.slice(-count);

          expect(result.length).toBeLessThanOrEqual(count);
          expect(result.map((r) => [r.at, r.decision, r.tool])).toEqual(
            expected.map((e) => [e.at, e.decision, expectedTool(e.tool)]),
          );
          for (const r of result) {
            expect(Object.keys(r).sort()).toEqual(['at', 'decision', 'tool']);
            expect(r.tool.length).toBeLessThanOrEqual(40);
          }

          const printed = result.map((r) => detail.decision('12:30:01', r.decision, r.tool)).join('\n');
          for (const e of good) {
            expect(printed).not.toContain(e.challengeId);
            expect(printed).not.toContain(e.reason);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

