// Property 22: invalid Hook_Input is denied before any I/O.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_HOOK_INPUT_BYTES } from '../core/hook-input.js';
import { CHAOS_BOT_TOKEN, runGuardWithChaos } from '../testing/index.js';

/** One invalid stdin text, and the field the Deny_Reason must name (if the field is the cause). */
interface Case {
  readonly label: string;
  readonly stdinText: string;
  readonly field?: 'tool_name' | 'tool_input' | 'session_key' | 'session_id';
}

const OVERSIZE = `{"tool_name":"x","tool_input":{"pad":"${'a'.repeat(MAX_HOOK_INPUT_BYTES)}"}}`;

const isJson = (s: string): boolean => {
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
};

const arbJsonValue = fc.jsonValue();
const arbNotString = arbJsonValue.filter((v) => typeof v !== 'string');
const arbNotRecord = arbJsonValue.filter((v) => typeof v !== 'object' || v === null || Array.isArray(v));
const arbValidInput = fc.dictionary(fc.string({ maxLength: 8 }).filter((k) => k !== '__proto__'), arbJsonValue, {
  maxKeys: 3,
});
const arbToolName = fc.string({ minLength: 1, maxLength: 20 });

const arbEmpty = fc.constant<Case>({ label: 'empty', stdinText: '' });
const arbTooLarge = fc.constant<Case>({ label: 'too large', stdinText: OVERSIZE });
const arbNotJson = fc
  .string({ minLength: 1, maxLength: 60 })
  .filter((s) => !isJson(s))
  .map<Case>((stdinText) => ({ label: 'not json', stdinText }));

// Valid JSON whose top level is not an object, or whose tool_name is missing, empty or not a string.
const arbBadToolName = fc
  .oneof(
    arbJsonValue.filter((v) => typeof v !== 'object' || v === null || Array.isArray(v)),
    fc.record({ tool_input: arbValidInput }),
    fc.record({ tool_name: fc.constant(''), tool_input: arbValidInput }),
    fc.record({ tool_name: arbNotString, tool_input: arbValidInput }),
  )
  .map<Case>((v) => ({ label: 'tool_name', stdinText: JSON.stringify(v), field: 'tool_name' }));

const arbBadToolInput = fc
  .oneof(
    fc.record({ tool_name: arbToolName }),
    fc.record({ tool_name: arbToolName, tool_input: arbNotRecord }),
  )
  .map<Case>((v) => ({ label: 'tool_input', stdinText: JSON.stringify(v), field: 'tool_input' }));

const arbBadSession = fc
  .tuple(
    arbToolName,
    arbValidInput,
    fc.constantFrom<'session_key' | 'session_id'>('session_key', 'session_id'),
    arbNotString,
    fc.option(fc.string({ maxLength: 10 }), { nil: undefined }),
  )
  .map<Case>(([tool_name, tool_input, field, bad, other]) => {
    const wire: Record<string, unknown> = { tool_name, tool_input, [field]: bad };
    const otherField = field === 'session_key' ? 'session_id' : 'session_key';
    if (other !== undefined) wire[otherField] = other;
    return { label: `bad ${field}`, stdinText: JSON.stringify(wire), field };
  });

const arbCase: fc.Arbitrary<Case> = fc.oneof(
  { arbitrary: arbEmpty, weight: 1 },
  { arbitrary: arbTooLarge, weight: 1 },
  { arbitrary: arbNotJson, weight: 3 },
  { arbitrary: arbBadToolName, weight: 3 },
  { arbitrary: arbBadToolInput, weight: 3 },
  { arbitrary: arbBadSession, weight: 3 },
);

describe('invalid hook input', () => {
  // Feature: guard, Property 22: Invalid hook input is denied before any I/O
  // **Validates: Requirements 8.2, 8.4, 8.5**
  it('exits 2 with a Deny_Reason, no network call and an empty stdout', async () => {
    await fc.assert(
      fc.asyncProperty(arbCase, async (c) => {
        const run = await runGuardWithChaos({ script: [{ kind: 'drop' }], stdinText: c.stdinText });
        expect(run.exitCode, c.label).toBe(2);
        expect(run.stdout, c.label).toEqual([]);
        expect(run.requests, c.label).toEqual([]);
        const stderr = run.stderr.join('');
        expect(stderr.length, c.label).toBeGreaterThan(0);
        expect(stderr, c.label).not.toContain(CHAOS_BOT_TOKEN);
        if (c.field !== undefined) expect(stderr, c.label).toContain(c.field);
      }),
      { numRuns: 100 },
    );
  }, 300_000);
});
