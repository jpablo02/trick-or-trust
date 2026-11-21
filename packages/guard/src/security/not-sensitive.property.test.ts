// Property 27: a not-sensitive call exits 0 with no I/O and no configuration check.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICY } from '../policy/index.js';
import { CHAOS_ENV, CHAOS_LOG, FsError, runGuardWithChaos, type ChaosRunOptions, type FsMethod } from '../testing/index.js';

const GUARD_VARS = Object.keys(CHAOS_ENV);

/** Any environment: each Guard variable is kept, missing, empty or garbage. */
const arbEnv: fc.Arbitrary<Record<string, string>> = fc
  .tuple(...GUARD_VARS.map(() => fc.constantFrom('keep', 'missing', 'empty', 'garbage')))
  .map((hows) => {
    const env: Record<string, string> = {};
    GUARD_VARS.forEach((name, i) => {
      const how = hows[i];
      if (how === 'keep') env[name] = CHAOS_ENV[name] as string;
      else if (how === 'empty') env[name] = '';
      else if (how === 'garbage') env[name] = 'not a url \u0000';
    });
    return env;
  });

const arbToolInput: fc.Arbitrary<Record<string, unknown>> = fc.dictionary(
  fc.string({ maxLength: 8 }).filter((k) => k !== '__proto__'),
  fc.oneof(fc.string({ maxLength: 20 }), fc.integer(), fc.boolean(), fc.constant(null), fc.array(fc.string({ maxLength: 6 }), { maxLength: 3 })),
  { maxKeys: 4 },
);

/** A Read_Only_Tool call with any tool_input. */
const arbReadOnly = fc.record({
  tool: fc.constantFrom(...DEFAULT_POLICY.readOnlyTools),
  input: arbToolInput,
});

const arbSegment = fc.stringMatching(/^[a-z][a-z0-9]{0,7}$/);
const arbSafeCommand = fc.constantFrom('ls', 'pwd', 'git status', 'git diff', 'pnpm test', 'echo hello', 'cat notes.txt', 'wc -l');

/** Faults on the file system calls that the Guard could use to read the Guard_Env_File. */
const arbFsFault = fc.constantFrom<FsMethod>('readFile', 'exists', 'stat', 'realpath', 'appendFile', 'mkdirp');

const arbFsError = fc.constantFrom(new Error('boom'), new FsError('EIO', 'x'), new FsError('EACCES', 'x'));

async function run(tool: string, input: Record<string, unknown>, extra: Partial<ChaosRunOptions>): Promise<void> {
  const run = await runGuardWithChaos({
    script: [{ kind: 'drop' }],
    argv: [],
    stdinText: JSON.stringify({ tool_name: tool, tool_input: input }),
    ...extra,
  });
  expect(run.exitCode).toBe(0);
  expect(run.stdout).toEqual([]);
  expect(run.stderr).toEqual([]);
  expect(run.requests).toEqual([]);
  expect(run.log).toEqual([]);
  expect(run.fs.read(CHAOS_LOG)).toBeUndefined();
  expect(run.fs.calls['appendFile'] ?? 0).toBe(0);
  expect(run.fs.calls['writeFileAtomic'] ?? 0).toBe(0);
}

describe('not-sensitive calls', () => {
  // Feature: guard, Property 27: Not-sensitive calls exit 0 with no I/O and no configuration check
  // **Validates: Requirements 9.11, 13.4**
  it('read-only tools exit 0 under any environment and any unreadable file system', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbReadOnly,
        arbEnv,
        fc.option(fc.tuple(arbFsFault, arbFsError), { nil: undefined }),
        async (call, env, fault) => {
          await run(call.tool, call.input, {
            env,
            setup: (fs) => {
              if (fault !== undefined) fs.fail(fault[0], fault[1]);
            },
          });
        },
      ),
      { numRuns: 100 },
    );
  }, 120_000);

  // Feature: guard, Property 27: Not-sensitive calls exit 0 with no I/O and no configuration check
  // **Validates: Requirements 9.11, 13.4**
  it('in-workspace file writes exit 0 under any Guard variables', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...DEFAULT_POLICY.fileWriteTools),
        fc.array(arbSegment, { minLength: 1, maxLength: 3 }),
        arbEnv,
        async (tool, segs, env) => {
          const path = `/work/${segs.join('/')}`;
          await run(tool, { path }, { env, setup: (fs) => fs.seedDir('/work') });
        },
      ),
      { numRuns: 100 },
    );
  }, 120_000);

  // Feature: guard, Property 27: Not-sensitive calls exit 0 with no I/O and no configuration check
  // **Validates: Requirements 9.11, 13.4**
  it('allow-listed shell commands exit 0 under any Guard variables', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...DEFAULT_POLICY.shellTools), arbSafeCommand, arbEnv, async (tool, command, env) => {
        await run(tool, { command }, { env, setup: (fs) => fs.seedDir('/work') });
      }),
      { numRuns: 100 },
    );
  }, 120_000);
});
