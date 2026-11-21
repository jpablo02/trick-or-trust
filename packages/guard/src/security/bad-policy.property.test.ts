// Property 28: an unusable policy file always denies, whatever the tool call is.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { denyReason } from '../core/deny.js';
import { DEFAULT_POLICY, MAX_POLICY_BYTES, serializePolicy, validatePolicy } from '../policy/index.js';
import {
  CHAOS_BOT_TOKEN,
  CHAOS_ENV,
  FsError,
  runGuardWithChaos,
  type ChaosRunOptions,
  type MemoryFs,
} from '../testing/index.js';

const POLICY_PATH = '/policy/guard-policy.json';

interface BadPolicy {
  readonly label: string;
  readonly setup: (fs: MemoryFs) => void;
}

const seed = (label: string, text: string): BadPolicy => ({ label, setup: (fs) => fs.seedFile(POLICY_PATH, text) });

// A tool call that the default Policy would classify as not_sensitive.
const arbCall = fc
  .constantFrom(...DEFAULT_POLICY.readOnlyTools)
  .map((tool) => JSON.stringify({ tool_name: tool, tool_input: { path: 'README.md' } }));

const arbUnreadable: fc.Arbitrary<BadPolicy> = fc.oneof(
  fc
    .constantFrom('EACCES', 'EIO', 'EPERM', 'ENOTDIR')
    .map((code) => ({
      label: `unreadable ${code}`,
      setup: (fs: MemoryFs) => {
        fs.seedFile(POLICY_PATH, JSON.stringify(DEFAULT_POLICY));
        fs.fail('readFile', new FsError(code, POLICY_PATH));
      },
    })),
  fc.constant<BadPolicy>({ label: 'unreadable directory', setup: (fs) => fs.seedDir(POLICY_PATH) }),
);

const arbTooLarge: fc.Arbitrary<BadPolicy> = fc
  .tuple(fc.integer({ min: 1, max: 4096 }), fc.constantFrom(' ', 'x', '{'))
  .map(([extra, ch]) => seed('too large', ch.repeat(MAX_POLICY_BYTES + extra)));

const arbMalformed: fc.Arbitrary<BadPolicy> = fc
  .oneof(
    fc.string({ maxLength: 60 }),
    fc.constantFrom('', '{', '}', '{"version":1', 'not json', "{'version':1}", '\u0000', '{"version":1,}'),
    fc.integer({ min: 1, max: serializePolicy(DEFAULT_POLICY).length - 1 }).map((n) => serializePolicy(DEFAULT_POLICY).slice(0, n)),
  )
  .filter((text) => {
    try {
      JSON.parse(text);
      return false;
    } catch {
      return true;
    }
  })
  .map((text) => seed('malformed', text));

const arbSchema: fc.Arbitrary<BadPolicy> = fc
  .oneof(
    fc.jsonValue(),
    fc.constantFrom<unknown>({}, [], null, 'x', 1, { version: 2 }, { version: 1 }, { ...DEFAULT_POLICY, extra: [] }, {
      ...DEFAULT_POLICY,
      readOnlyTools: 'readFile',
    }, { ...DEFAULT_POLICY, shellTools: [''] }, { ...DEFAULT_POLICY, shellTools: [5] }),
  )
  .filter((value) => !validatePolicy(value).ok)
  .map((value) => seed('schema', JSON.stringify(value)));

const arbConflict: fc.Arbitrary<BadPolicy> = fc
  .tuple(
    fc.constantFrom('readOnlyTools', 'sensitiveTools', 'fileWriteTools', 'shellTools'),
    fc.constantFrom('readOnlyTools', 'sensitiveTools', 'fileWriteTools', 'shellTools'),
    fc.stringMatching(/^[a-zA-Z_]{1,12}$/),
  )
  .filter(([a, b]) => a !== b)
  .map(([a, b, name]) => {
    const policy = { ...DEFAULT_POLICY, [a]: [...DEFAULT_POLICY[a as 'readOnlyTools'], name], [b]: [...DEFAULT_POLICY[b as 'readOnlyTools'], name] };
    return seed('conflicting classes', JSON.stringify(policy));
  });

const arbBadPolicy = fc.oneof(arbUnreadable, arbTooLarge, arbMalformed, arbSchema, arbConflict);

describe('an unusable Policy file', () => {
  it('baseline: a valid Policy file lets a read-only call through', async () => {
    const run = await runGuardWithChaos({
      script: [{ kind: 'drop' }],
      argv: [],
      stdinText: JSON.stringify({ tool_name: 'readFile', tool_input: { path: 'README.md' } }),
      env: { ...CHAOS_ENV, TTT_GUARD_POLICY: POLICY_PATH },
      setup: (fs) => fs.seedFile(POLICY_PATH, serializePolicy(DEFAULT_POLICY)),
    });
    expect(run.exitCode).toBe(0);
  }, 60_000);

  // Feature: guard, Property 28: An unusable policy file denies
  // **Validates: Requirements 9.8**
  it('always exits 2 with policy_invalid, and lets no call through as not_sensitive', async () => {
    await fc.assert(
      fc.asyncProperty(arbBadPolicy, arbCall, fc.boolean(), async (bad, call, viaArg) => {
        const options: ChaosRunOptions = {
          script: [{ kind: 'drop' }],
          argv: viaArg ? ['--policy', POLICY_PATH] : [],
          env: viaArg ? CHAOS_ENV : { ...CHAOS_ENV, TTT_GUARD_POLICY: POLICY_PATH },
          stdinText: call,
          setup: bad.setup,
        };
        const run = await runGuardWithChaos(options);
        expect(run.exitCode, bad.label).toBe(2);
        expect(run.stdout, bad.label).toEqual([]);
        expect(run.stderr.join(''), bad.label).toContain(denyReason('policy_invalid'));
        expect(run.stderr.join(''), bad.label).not.toContain(CHAOS_BOT_TOKEN);
        expect(run.requests, bad.label).toEqual([]);
      }),
      { numRuns: 100 },
    );
  }, 600_000);
});
