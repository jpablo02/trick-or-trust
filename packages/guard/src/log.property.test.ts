// Property 2: the decision log records tool_input field names only, never values or secrets.
// **Validates: Requirements 2.3**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { formatLogLine, MAX_LOG_FIELD_LENGTH, MAX_LOG_FIELDS } from './log.js';

const base = { at: 1767225600000, decision: 'deny' as const, tool: 'fs_write', challengeId: '', reason: 'No answer.' };

// Names are lowercase letters and values are tagged, so a value can never occur inside a name.
const arbName = fc.stringMatching(/^[a-z]{1,70}$/);
const arbTaggedValue = fc.stringMatching(/^[0-9a-f]{12}$/).map((s) => `VALUE_${s}`);
const arbSecret = fc.stringMatching(/^[0-9a-f]{12}$/).map((s) => `SECRET_${s}`);

describe('Property 2: decision log fields', () => {
  it('fields are the sorted unique names after the caps, and no value or secret is written', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(arbName, arbTaggedValue), { maxLength: 45 }),
        arbSecret,
        fc.boolean(),
        (entries, secret, nest) => {
          const input: Record<string, unknown> = {};
          for (const [name, value] of entries) input[name] = nest ? { inner: value, token: secret } : `${value} ${secret}`;
          const line = formatLogLine({ ...base, fields: Object.keys(input) }, [secret]);
          const parsed = JSON.parse(line) as { fields: string[] };
          const expected = [...new Set(Object.keys(input).map((n) => n.slice(0, MAX_LOG_FIELD_LENGTH)))].sort().slice(0, MAX_LOG_FIELDS);
          expect(parsed.fields).toEqual(expected);
          expect(line).not.toContain('VALUE_');
          expect(line).not.toContain(secret);
          expect(line.endsWith('\n')).toBe(true);
          expect(Object.keys(parsed).slice(0, 5)).toEqual(['at', 'decision', 'tool', 'challengeId', 'reason']);
        },
      ),
      { numRuns: 100 },
    );
  });
});
