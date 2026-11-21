// Feature: guard, Property 46: Assume-sensitive mode asks the Owner for every call
// **Validates: Requirements 9.13, 9.14, 20.15**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICY, MAX_POLICY_BYTES } from '../policy/index.js';
import { CHAOS_ENV, runGuardWithChaos, type ChaosRunOptions } from '../testing/chaos-run.js';
import type { ChaosAnswer } from '../testing/relay-chaos.js';
import type { MemoryFs } from '../testing/fs.js';

const POLICY_PATH = '/policy/guard-policy.json';

type PolicyState = 'missing' | 'directory' | 'oversize' | 'malformed' | 'schema-invalid' | 'valid';

const seedPolicy = (fs: MemoryFs, state: PolicyState): void => {
  switch (state) {
    case 'missing':
      return;
    case 'directory':
      fs.seedDir(POLICY_PATH);
      return;
    case 'oversize':
      fs.seedFile(POLICY_PATH, ' '.repeat(MAX_POLICY_BYTES + 1));
      return;
    case 'malformed':
      fs.seedFile(POLICY_PATH, '{"version":1,');
      return;
    case 'schema-invalid':
      fs.seedFile(POLICY_PATH, JSON.stringify({ version: 99, readOnlyTools: 'x' }));
      return;
    case 'valid':
      fs.seedFile(POLICY_PATH, JSON.stringify(DEFAULT_POLICY));
  }
};

/** Records every Fs access whose path is the Policy file. */
const watchPolicy = (fs: MemoryFs, touched: string[]): void => {
  const target = POLICY_PATH.toLowerCase();
  for (const method of ['readFile', 'stat', 'exists', 'realpath', 'isDirectory'] as const) {
    const original = fs[method].bind(fs) as (path: string, ...rest: never[]) => Promise<unknown>;
    (fs as unknown as Record<string, unknown>)[method] = (path: string, ...rest: never[]) => {
      if (path.replaceAll('\\', '/').toLowerCase().includes(target)) touched.push(`${method} ${path}`);
      return original(path, ...rest);
    };
  }
};

const arbState = fc.constantFrom<PolicyState>('missing', 'directory', 'oversize', 'malformed', 'schema-invalid', 'valid');

const arbToolName = fc.oneof(
  fc.constantFrom(...DEFAULT_POLICY.readOnlyTools),
  fc.constantFrom('Read File', 'Write File', 'Run Command', 'Search Files', 'fs_read', 'grep', 'glob', 'execute_bash'),
  fc.stringMatching(/^[A-Za-z][A-Za-z0-9_ ]{0,30}$/),
);

const arbInput = fc.oneof(
  fc.constant({}),
  fc.record({ path: fc.stringMatching(/^[A-Za-z0-9 ./_-]{0,40}$/) }),
  fc.record({ command: fc.stringMatching(/^[A-Za-z0-9 ./_-]{0,40}$/) }),
);

const arbAnswer = fc.tuple(
  fc.constantFrom<'owner-ok' | 'attacker' | 'other'>('owner-ok', 'attacker', 'other'),
  fc.integer({ min: 0, max: 5000 }),
);

const toAnswer = (kind: 'owner-ok' | 'attacker' | 'other', delayMs: number): ChaosAnswer => ({
  kind: 'signed',
  signer: kind === 'attacker' ? 'attacker' : 'owner',
  target: kind === 'other' ? 'other' : 'posted',
  delayMs,
});

describe('Property 46: assume-sensitive mode asks the Owner for every call', () => {
  it('posts a Challenge for every call, never opens the Policy, and exits 0 iff the Owner answered validly', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbToolName,
        arbInput,
        arbState,
        arbAnswer,
        fc.boolean(),
        async (toolName, toolInput, state, [kind, delayMs], viaArg) => {
          const touched: string[] = [];
          const options: ChaosRunOptions = {
            script: [toAnswer(kind, delayMs)],
            argv: viaArg ? ['--assume-sensitive', '--policy', POLICY_PATH] : ['--assume-sensitive'],
            env: viaArg ? CHAOS_ENV : { ...CHAOS_ENV, TTT_GUARD_POLICY: POLICY_PATH },
            stdinText: JSON.stringify({ tool_name: toolName, tool_input: toolInput }),
            setup: (fs) => {
              seedPolicy(fs, state);
              watchPolicy(fs, touched);
            },
          };
          const run = await runGuardWithChaos(options);

          // 9.13, 20.15: the call is sensitive, so a Challenge was posted.
          expect(run.posted, `${toolName} ${state}`).toBeDefined();
          // 9.14: the Policy file is never opened.
          expect(touched, `${toolName} ${state}`).toEqual([]);
          // Exit 0 iff a valid Challenge_Response from the Owner arrived.
          expect(run.exitCode, `${toolName} ${state} ${kind}`).toBe(kind === 'owner-ok' ? 0 : 2);
          expect(run.stdout).toEqual([]);
        },
      ),
      { numRuns: 100 },
    );
  }, 600_000);
});
