// Property 35: every sensitive decision is logged once, and a log failure denies.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  arbForgedJws,
  CHAOS_BOT_TOKEN,
  CHAOS_CHALLENGE_ID,
  CHAOS_LOG,
  FsError,
  runGuardWithChaos,
  type ChaosAnswer,
  type ChaosRunOptions,
  type ChaosScript,
  type ChaosSigner,
  type ChaosTarget,
  type FsMethod,
} from '../testing/index.js';

const VALID: readonly ChaosAnswer[] = [{ kind: 'signed', signer: 'owner', target: 'posted', delayMs: 0 }];

/** A sensitive call whose tool name may carry the bot token and may be longer than the log limit. */
const arbToolName = fc
  .tuple(
    fc.stringMatching(/^[A-Za-z0-9 _.-]{0,120}$/),
    fc.boolean(),
    fc.stringMatching(/^[A-Za-z0-9 _.-]{0,200}$/),
  )
  .map(([head, withToken, tail]) => `${head}${withToken ? CHAOS_BOT_TOKEN : ''}${tail}`)
  .filter((name) => name.length > 0);

const stdinFor = (tool: string): string =>
  JSON.stringify({ tool_name: tool, tool_input: { text: 'TOPSECRET', nested: { k: 'TOPSECRET' } } });

/**
 * Outcomes that end in bounded virtual time: the valid approval, or a deny at a different step.
 * (Not `arbChaosScript`: a script ending in an immediate 204 makes the Guard repoll without the
 * non-advancing virtual clock ever moving, so the run never ends.)
 */
interface Outcome {
  readonly label: string;
  readonly options: Partial<ChaosRunOptions> & { readonly script: ChaosScript };
}
const outcome = (label: string, options: Outcome['options']): Outcome => ({ label, options });
const arbOutcome: fc.Arbitrary<Outcome> = fc.oneof(
  { weight: 3, arbitrary: fc.constant(outcome('allow', { script: VALID })) },
  fc.constant(outcome('unbound', { script: VALID, bound: false })),
  fc.constant(outcome('post 503', { script: VALID, post: { status: 503, body: '' } })),
  fc.constant(outcome('notify 500', { script: VALID, notify: { status: 500, body: '' } })),
  fc.constant(outcome('poll 410', { script: [{ kind: 'raw', status: 410, body: '', delayMs: 0 }] })),
  fc.constant(outcome('poll drop', { script: [{ kind: 'drop' }] })),
  fc.constant(outcome('poll 200 malformed', { script: [{ kind: 'raw', status: 200, body: '{}', delayMs: 0 }] })),
  arbForgedJws.map((jws) => outcome('forged', { script: [{ kind: 'forged', jws, delayMs: 0 }] })),
  fc
    .constantFrom<[ChaosSigner, ChaosTarget]>(['attacker', 'posted'], ['owner', 'other'], ['attacker', 'other'])
    .map(([signer, target]) => outcome(`signed ${signer}/${target}`, { script: [{ kind: 'signed', signer, target, delayMs: 0 }] })),
);

describe('decision log', () => {
  // Feature: guard, Property 35: Every sensitive decision is logged once, and a log failure denies
  // **Validates: Requirements 13.6, 13.7**
  it('appends exactly one entry per sensitive decision with the five named fields and no secret', async () => {
    await fc.assert(
      fc.asyncProperty(arbToolName, arbOutcome, async (tool, o) => {
        const run = await runGuardWithChaos({ ...o.options, stdinText: stdinFor(tool) });
        const l = o.label;

        expect(run.exitCode, l).toBe(o.label === 'allow' ? 0 : 2);
        expect(run.log, l).toHaveLength(1);
        const entry = run.log[0] as Record<string, unknown>;
        expect(Object.keys(entry).sort(), l).toEqual(['at', 'challengeId', 'decision', 'fields', 'reason', 'tool']);
        expect(entry['decision'], l).toBe(run.exitCode === 0 ? 'allow' : 'deny');
        expect(entry['challengeId'], l).toBe(run.posted === undefined ? '' : CHAOS_CHALLENGE_ID);
        if (run.exitCode === 0) expect(entry['reason'], l).toBe('');
        else expect((entry['reason'] as string).length, l).toBeGreaterThan(0);

        const loggedTool = entry['tool'] as string;
        expect(loggedTool.length, l).toBeLessThanOrEqual(256);
        expect(loggedTool, l).not.toContain(CHAOS_BOT_TOKEN);

        const raw = run.fs.read(CHAOS_LOG) ?? '';
        expect(raw, l).not.toContain('TOPSECRET');
        expect(raw, l).not.toContain(CHAOS_BOT_TOKEN);
        expect(raw.endsWith('\n'), l).toBe(true);
        expect(run.fs.modeOf(CHAOS_LOG), l).toBe(0o600);
      }),
      { numRuns: 100 },
    );
  }, 600_000);

  // Feature: guard, Property 35: Every sensitive decision is logged once, and a log failure denies
  // **Validates: Requirements 13.6, 13.7**
  it('denies with exit 2 when the append fails, even after a valid approval', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbToolName,
        arbOutcome,
        fc.constantFrom<FsMethod>('appendFile', 'mkdirp'),
        fc.constantFrom(new Error('boom'), new FsError('EIO', 'x'), new FsError('EACCES', 'x'), new FsError('ENOSPC', 'x')),
        async (tool, o, method, error) => {
          const run = await runGuardWithChaos({
            ...o.options,
            stdinText: stdinFor(tool),
            setup: (fs) => fs.fail(method, error),
          });
          const l = `${o.label} / ${method}`;
          expect(run.exitCode, l).toBe(2);
          expect(run.stdout, l).toEqual([]);
          expect(run.log, l).toEqual([]);
          expect(run.stderr.join(''), l).not.toBe('');
          expect(run.stderr.join(''), l).not.toContain(CHAOS_BOT_TOKEN);
          if (o.label === 'allow') expect(run.stderr.join(''), l).toMatch(/log/i);
        },
      ),
      { numRuns: 100 },
    );
  }, 600_000);

  it('baseline: a valid approval with a working log is allowed and logged once', async () => {
    const run = await runGuardWithChaos({ script: VALID });
    expect(run.exitCode).toBe(0);
    expect(run.log).toHaveLength(1);
    expect(run.log[0]).toMatchObject({ decision: 'allow', tool: 'sendMessage', challengeId: CHAOS_CHALLENGE_ID, reason: '' });
  }, 60_000);
});
