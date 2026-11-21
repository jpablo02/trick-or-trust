// Feature: guard, Property 47: The session identifier never changes the decision
// Validates: Requirements 8.5, 8.6, 20.16
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICY } from '../policy/index.js';
import { CHAOS_ENV, runGuardWithChaos, type ChaosAnswer, type ChaosRunResult } from '../testing/index.js';

const arbSessionValue: fc.Arbitrary<string | undefined> = fc.oneof(
  fc.constant(undefined),
  fc.string({ minLength: 0, maxLength: 24 }),
  fc.string({ minLength: 1, maxLength: 200, unit: 'binary' }),
);

const arbSession: fc.Arbitrary<{ key: string | undefined; id: string | undefined }> = fc.record({
  key: arbSessionValue,
  id: arbSessionValue,
});

const arbInput: fc.Arbitrary<Record<string, unknown>> = fc.dictionary(
  fc.string({ maxLength: 8 }).filter((k) => k !== '__proto__'),
  fc.oneof(fc.string({ maxLength: 12 }), fc.integer(), fc.boolean()),
  { maxKeys: 3 },
);

const arbCall: fc.Arbitrary<{ tool: string; input: Record<string, unknown> }> = fc.oneof(
  fc.record({ tool: fc.constant('sendMessage'), input: arbInput }),
  fc.record({ tool: fc.constantFrom(...DEFAULT_POLICY.readOnlyTools), input: arbInput }),
  fc.record({
    tool: fc.constantFrom(...DEFAULT_POLICY.shellTools),
    input: fc.constantFrom('ls', 'git status', 'rm -rf /').map((command) => ({ command })),
  }),
  fc.record({ tool: fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9_]{0,11}$/), input: arbInput }),
);

const arbAnswer: fc.Arbitrary<ChaosAnswer> = fc.oneof(
  fc.constant<ChaosAnswer>({ kind: 'signed', signer: 'owner', target: 'posted', delayMs: 0 }),
  fc.constant<ChaosAnswer>({ kind: 'signed', signer: 'attacker', target: 'posted', delayMs: 0 }),
  fc.constant<ChaosAnswer>({ kind: 'signed', signer: 'owner', target: 'other', delayMs: 0 }),
  fc.constant<ChaosAnswer>({ kind: 'raw', status: 410, body: '', delayMs: 0 }),
  fc.constant<ChaosAnswer>({ kind: 'raw', status: 200, body: '{"nope":1}', delayMs: 0 }),
);

const arbEnv: fc.Arbitrary<Record<string, string>> = fc.oneof(
  fc.constant({ ...CHAOS_ENV }),
  fc.constantFrom(...Object.keys(CHAOS_ENV)).map((name) => {
    const env = { ...CHAOS_ENV };
    delete env[name];
    return env;
  }),
);

const arbFlags: fc.Arbitrary<string[]> = fc.constantFrom([], ['--assume-sensitive']);

function payload(
  call: { tool: string; input: Record<string, unknown> },
  session: { key: string | undefined; id: string | undefined },
): string {
  const body: Record<string, unknown> = { tool_name: call.tool, tool_input: call.input };
  if (session.key !== undefined) body['session_key'] = session.key;
  if (session.id !== undefined) body['session_id'] = session.id;
  return JSON.stringify(body);
}

function decisionOf(run: ChaosRunResult): unknown {
  return { exitCode: run.exitCode, stderr: run.stderr, purpose: run.posted?.purpose };
}

describe('Property 47: the session identifier never changes the decision', () => {
  it('any session_key / session_id (or none) gives the same exit code, stderr and posted purpose', async () => {
    await fc.assert(
      fc.asyncProperty(arbCall, arbEnv, arbFlags, arbAnswer, arbSession, async (call, env, argv, answer, session) => {
        const base = await runGuardWithChaos({
          script: [answer],
          argv,
          env,
          stdinText: payload(call, { key: undefined, id: undefined }),
        });
        const varied = await runGuardWithChaos({
          script: [answer],
          argv,
          env,
          stdinText: payload(call, session),
        });
        expect(decisionOf(varied)).toEqual(decisionOf(base));
      }),
      { numRuns: 100 },
    );
  }, 300_000);
});
