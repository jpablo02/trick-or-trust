// Feature: agent-payments, Property 26: Guard log unchanged
// **Validates: Requirements 5.5, 11.10**
// Written before the change: the oracle below is an independent copy of the pre-change line format.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { redact } from './core/deny.js';
import { formatLogLine, MAX_LOG_FIELD_LENGTH, MAX_LOG_FIELDS, MAX_LOG_TOOL_LENGTH } from './log.js';

function oracle(
  e: { at: number; decision: 'allow' | 'deny'; tool: string; challengeId: string; reason: string; fields?: string[] },
  secrets: string[],
): string {
  const tool = redact(e.tool, secrets).slice(0, MAX_LOG_TOOL_LENGTH);
  const fields = [...new Set((e.fields ?? []).map((n) => redact(n, secrets).slice(0, MAX_LOG_FIELD_LENGTH)))]
    .sort()
    .slice(0, MAX_LOG_FIELDS);
  return (
    '{"at":' + JSON.stringify(e.at) +
    ',"decision":' + JSON.stringify(e.decision) +
    ',"tool":' + JSON.stringify(tool) +
    ',"challengeId":' + JSON.stringify(e.challengeId) +
    ',"reason":' + JSON.stringify(e.reason) +
    ',"fields":' + JSON.stringify(fields) +
    '}\n'
  );
}

describe('Feature: agent-payments, Property 26: Guard log unchanged', () => {
  it('a Guard entry without detail is byte-equal to the pre-change format', () => {
    fc.assert(
      fc.property(
        fc.record({
          at: fc.integer({ min: 0, max: 4_102_444_800_000 }),
          decision: fc.constantFrom('allow' as const, 'deny' as const),
          tool: fc.string({ maxLength: 300 }),
          challengeId: fc.string({ maxLength: 40 }),
          reason: fc.string({ maxLength: 80 }),
          fields: fc.option(fc.array(fc.string({ maxLength: 80 }), { maxLength: 40 }), { nil: undefined }),
        }),
        fc.array(fc.string({ minLength: 4, maxLength: 12 }), { maxLength: 3 }),
        (entry, secrets) => {
          const input = entry.fields === undefined ? { ...entry, fields: undefined } : entry;
          const { fields, ...rest } = input;
          const e = fields === undefined ? rest : { ...rest, fields };
          expect(formatLogLine(e, secrets)).toBe(oracle(entry as never, secrets));
        },
      ),
      { numRuns: 200 },
    );
  });

  it('with detail, the line is the old line plus one trailing "detail" key; values are redacted and bounded', () => {
    const arbKey = fc.stringMatching(/^[A-Za-z][A-Za-z0-9_]{0,40}$/);
    const arbValue = fc.oneof(fc.string({ maxLength: 300 }), fc.integer(), fc.double(), fc.constant(Number.NaN));
    fc.assert(
      fc.property(
        fc.record({
          at: fc.integer({ min: 0, max: 4_102_444_800_000 }),
          decision: fc.constantFrom('allow' as const, 'deny' as const),
          tool: fc.string({ maxLength: 40 }),
          challengeId: fc.string({ maxLength: 40 }),
          reason: fc.string({ maxLength: 80 }),
          fields: fc.array(fc.string({ maxLength: 20 }), { maxLength: 5 }),
        }),
        fc.dictionary(arbKey, arbValue, { maxKeys: 24 }),
        fc.stringMatching(/^SECRET_[0-9a-f]{8}$/),
        (entry, detail, secret) => {
          const withSecret: Record<string, string | number> = { ...detail, leak: `x ${secret} y` };
          const line = formatLogLine({ ...entry, detail: withSecret }, [secret]);
          const old = oracle(entry, [secret]);
          expect(line.startsWith(old.slice(0, -2))).toBe(true);
          expect(line.slice(old.length - 2, old.length + 8)).toBe(',"detail":');
          const parsed = JSON.parse(line) as Record<string, unknown>;
          expect(Object.keys(parsed)).toEqual(['at', 'decision', 'tool', 'challengeId', 'reason', 'fields', 'detail']);
          const written = parsed['detail'] as Record<string, unknown>;
          const keys = Object.keys(written);
          expect(keys).toEqual([...keys].sort());
          expect(keys.length).toBeLessThanOrEqual(16);
          for (const k of keys) {
            expect(k).toMatch(/^[A-Za-z][A-Za-z0-9_]{0,31}$/);
            const v = written[k];
            if (typeof v === 'string') expect(v.length).toBeLessThanOrEqual(256);
            else expect(typeof v === 'number' && Number.isFinite(v)).toBe(true);
          }
          expect(line).not.toContain(secret);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('fixed expected line with detail', () => {
    const line = formatLogLine(
      {
        at: 2,
        decision: 'allow',
        tool: 'ttt_pay',
        challengeId: '',
        reason: '',
        detail: { reason: 'no_mandate', amount: 50000, origin: 'https://shop.example', 'bad key': 'x' },
      },
      [],
    );
    expect(line).toBe(
      '{"at":2,"decision":"allow","tool":"ttt_pay","challengeId":"","reason":"","fields":[],"detail":{"amount":50000,"origin":"https://shop.example","reason":"no_mandate"}}\n',
    );
  });

  it('fixed expected line', () => {
    const line = formatLogLine(
      { at: 1, decision: 'deny', tool: 'fs_write', challengeId: 'c1', reason: 'No answer.', fields: ['b', 'a', 'a'] },
      [],
    );
    expect(line).toBe('{"at":1,"decision":"deny","tool":"fs_write","challengeId":"c1","reason":"No answer.","fields":["a","b"]}\n');
  });
});
