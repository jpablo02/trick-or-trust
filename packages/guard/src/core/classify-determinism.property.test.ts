import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY, type Policy } from '../policy/index.js';
import { classify, type Resolved } from './classify.js';
import type { HookInput } from './hook-input.js';

const TOOLS = [
  ...DEFAULT_POLICY.readOnlyTools,
  ...DEFAULT_POLICY.sensitiveTools,
  ...DEFAULT_POLICY.fileWriteTools,
  ...DEFAULT_POLICY.shellTools,
  'unlistedTool',
  'mcp_custom',
];

const toolNameArb = fc.oneof(fc.constantFrom(...TOOLS), fc.string({ minLength: 1, maxLength: 20 }));

const pathArb = fc.oneof(
  fc.constantFrom(
    '/work/app/a.ts',
    '/work/app',
    '/work/app/../x',
    '/etc/passwd',
    'rel/a.ts',
    'C:\\Work\\App\\a.ts',
    'D:\\other\\b',
    '',
  ),
  fc.string({ maxLength: 30 }),
);

const commandArb = fc.oneof(
  fc.constantFrom(
    'ls',
    'cat /work/app/a.ts',
    'cat /etc/passwd',
    'git status',
    'echo hi; rm -rf /',
    'ls ../x',
    'pnpm test',
    'ls --dir=/work/app',
    '',
  ),
  fc.string({ maxLength: 40 }),
);

const fieldValueArb = fc.oneof(
  pathArb,
  commandArb,
  fc.array(pathArb, { maxLength: 3 }),
  fc.integer(),
  fc.constant(null),
);

const toolInputArb = fc.dictionary(
  fc.constantFrom('path', 'file_path', 'paths', 'target', 'command', 'cmd', 'other'),
  fieldValueArb,
  { maxKeys: 4 },
);

const hookArb: fc.Arbitrary<HookInput> = fc.record({
  toolName: toolNameArb,
  toolInput: toolInputArb,
});

const listArb = fc.array(toolNameArb, { maxLength: 4 });

const policyArb: fc.Arbitrary<Policy> = fc.oneof(
  fc.constant(DEFAULT_POLICY),
  fc.record({
    version: fc.constant(1 as const),
    readOnlyTools: listArb,
    sensitiveTools: listArb,
    fileWriteTools: listArb,
    pathFields: fc.array(fc.constantFrom('path', 'file_path', 'paths', 'target', 'other'), {
      maxLength: 4,
    }),
    shellTools: listArb,
    commandFields: fc.array(fc.constantFrom('command', 'cmd', 'other'), { maxLength: 3 }),
    safeShellCommands: fc.array(fc.constantFrom('ls', 'cat', 'echo', 'git status', 'pnpm test'), {
      maxLength: 4,
    }),
  }),
);

const resolvedArb: fc.Arbitrary<Resolved> = fc
  .record({
    platform: fc.constantFrom('posix' as const, 'win32' as const),
    workspace: fc.oneof(fc.constant(undefined), fc.constantFrom('/work/app', 'C:\\Work\\App', 'rel')),
    entries: fc.array(
      fc.tuple(pathArb, fc.oneof(fc.constant(undefined), pathArb)),
      { maxLength: 6 },
    ),
  })
  .map(({ platform, workspace, entries }) => ({ platform, workspace, paths: new Map(entries) }));

describe('Property 25: Classification is deterministic', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // Feature: guard, Property 25
  // **Validates: Requirements 9.7**
  it('returns the same result when the clock, the environment and earlier calls change', () => {
    fc.assert(
      fc.property(
        hookArb,
        policyArb,
        resolvedArb,
        fc.array(fc.tuple(hookArb, resolvedArb), { maxLength: 3 }),
        fc.date({ noInvalidDate: true }),
        fc.dictionary(fc.constantFrom('TOT_X', 'GUARD_POLICY', 'HOME', 'PATH'), fc.string({ maxLength: 10 }), {
          maxKeys: 3,
        }),
        (hook, policy, resolved, others, later, envChanges) => {
          const hookBefore = structuredClone(hook);
          const policyBefore = structuredClone(policy);

          vi.useFakeTimers();
          vi.setSystemTime(new Date(0));
          const first = classify(hook, policy, resolved);

          // Change the world: other calls, the clock, and environment variables.
          for (const [h, r] of others) classify(h, policy, r);
          vi.setSystemTime(later);
          const saved = { ...process.env };
          try {
            for (const [k, v] of Object.entries(envChanges)) process.env[k] = v;
            const second = classify(hook, policy, resolved);
            expect(second).toBe(first);
          } finally {
            for (const k of Object.keys(envChanges)) {
              if (saved[k] === undefined) delete process.env[k];
              else process.env[k] = saved[k];
            }
            vi.useRealTimers();
          }

          // Inputs are not mutated by classification.
          expect(hook).toEqual(hookBefore);
          expect(policy).toEqual(policyBefore);
        },
      ),
      { numRuns: 200 },
    );
  });
});
