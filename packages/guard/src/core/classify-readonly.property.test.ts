import fc from 'fast-check';
import { describe, it } from 'vitest';
import { DEFAULT_POLICY } from '../policy/default.js';
import { classify, type Resolved } from './classify.js';
import type { HookInput } from './hook-input.js';

// Feature: guard, Property 24: Read-only tools are never sensitive and unlisted tools always are
// **Validates: Requirements 9.5, 9.6, 9.15, 20.12**

const LISTED = new Set<string>([
  ...DEFAULT_POLICY.readOnlyTools,
  ...DEFAULT_POLICY.sensitiveTools,
  ...DEFAULT_POLICY.fileWriteTools,
  ...DEFAULT_POLICY.shellTools,
]);

const resolvedArb: fc.Arbitrary<Resolved> = fc.record({
  platform: fc.constantFrom('posix' as const, 'win32' as const),
  workspace: fc.option(fc.constantFrom('/ws', 'C:\\ws'), { nil: undefined }),
  paths: fc.constant(new Map<string, string | undefined>()),
});

const toolInputArb: fc.Arbitrary<Record<string, unknown>> = fc.oneof(
  fc.constant({}),
  fc.dictionary(fc.string({ maxLength: 12 }), fc.jsonValue(), { maxKeys: 6 }),
  fc.record({
    path: fc.string(),
    command: fc.string(),
    cmd: fc.oneof(fc.string(), fc.integer()),
    paths: fc.array(fc.string()),
  }),
);

const unlistedNameArb = fc
  .oneof(fc.string({ maxLength: 40 }), fc.stringMatching(/^[a-zA-Z_][a-zA-Z0-9_]{0,30}$/))
  .filter((n) => !LISTED.has(n));

const sessionArb = fc.option(fc.string({ maxLength: 20 }), { nil: undefined });

const hook = (toolName: string, toolInput: Record<string, unknown>, sessionKey?: string): HookInput =>
  sessionKey === undefined ? { toolName, toolInput } : { toolName, toolInput, sessionKey };

describe('Property 24: Read-only tools are never sensitive and unlisted tools always are', () => {
  it('classifies every read-only tool as not_sensitive for any tool_input', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...DEFAULT_POLICY.readOnlyTools),
        toolInputArb,
        resolvedArb,
        sessionArb,
        (name, input, resolved, session) =>
          classify(hook(name, input, session), DEFAULT_POLICY, resolved) === 'not_sensitive',
      ),
      { numRuns: 200 },
    );
  });

  it('classifies every tool in no default list as sensitive for any tool_input', () => {
    fc.assert(
      fc.property(
        unlistedNameArb,
        toolInputArb,
        resolvedArb,
        sessionArb,
        (name, input, resolved, session) =>
          classify(hook(name, input, session), DEFAULT_POLICY, resolved) === 'sensitive',
      ),
      { numRuns: 200 },
    );
  });
});
