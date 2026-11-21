// Feature: guard, Property 30
// Property 30: Time_Budget bounds the challenge and the run.
// **Validates: Requirements 10.3, 10.11, 11.10, 20.11**
import { issueBinding, signChallenge, type Challenge } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { MAX_BUDGET_SECONDS, MIN_BUDGET_SECONDS, pollDeadline, timeBudgetSeconds } from '../core/budget.js';
import { denyReason } from '../core/deny.js';
import type { GuardDeps, Network } from '../deps.js';
import { runGuard } from '../guard.js';
import { AGENT_KEY_FILE, BINDING_FILE } from '../keystore.js';
import {
  agentKey,
  CHAOS_CHALLENGE_ID,
  CHAOS_ENV,
  CHAOS_SENSITIVE_CALL,
  CHAOS_START_MS,
  CHAOS_STORE,
  createFakeProcess,
  createFakeStdin,
  createMemoryFs,
  createScriptedNetwork,
  createVirtualClock,
  ownerKey,
  type TestKey,
} from '../testing/index.js';

const NUM_RUNS = 100;
const HARD_LIMIT_MS = 290_000;
const WATCHDOG_MS = 288_000;
const MAX_HOLD_MS = 25_000;

describe('Property 30: Time_Budget bounds the challenge and the run (pure budget)', () => {
  it('equals min(280, 280 - elapsed) for any start and any elapsed from 0 to 290 s', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 4_000_000_000_000 }),
        fc.integer({ min: 0, max: HARD_LIMIT_MS }),
        (start, elapsedMs) => {
          const budget = timeBudgetSeconds(start, start + elapsedMs);
          const expected = Math.max(0, Math.min(280, 280 - elapsedMs / 1000));
          expect(budget).toBeCloseTo(expected, 9);
          expect(budget).toBeLessThanOrEqual(MAX_BUDGET_SECONDS);
          expect(budget >= MIN_BUDGET_SECONDS).toBe(elapsedMs <= 270_000);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('never lets polling run past start + 280 s or past the Challenge expiry', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 4_000_000_000_000 }),
        fc.integer({ min: -10_000_000, max: 10_000_000 }),
        (start, delta) => {
          const deadline = pollDeadline(start, start + delta);
          expect(deadline).toBeLessThanOrEqual(start + 280_000);
          expect(deadline).toBeLessThanOrEqual(start + delta);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});

describe('Property 30: Time_Budget bounds the challenge and the run (runGuard flows)', () => {
  let owner: TestKey;
  let agent: TestKey;
  let bindingJson: string;

  beforeAll(async () => {
    owner = await ownerKey();
    agent = await agentKey();
    const issued = await issueBinding(
      { ownerKey: owner.signer, agentDid: agent.did, expiresAt: CHAOS_START_MS + 10 * 86_400_000 },
      { clock: () => CHAOS_START_MS },
    );
    if (!issued.ok) throw new Error('issue failed');
    bindingJson = JSON.stringify({ v: 1, credential: issued.value.credential });
  });

  /** Relay behaviour: some silent holds, then either silence or a valid owner answer after `answerDelayMs`. */
  interface Relay {
    readonly holds: readonly number[];
    readonly answerDelayMs: number | undefined;
  }

  const arbRelay: fc.Arbitrary<Relay> = fc.record({
    holds: fc.array(fc.integer({ min: 1000, max: MAX_HOLD_MS }), { maxLength: 14 }),
    answerDelayMs: fc.option(fc.integer({ min: 0, max: MAX_HOLD_MS }), { nil: undefined }),
  });

  interface Run {
    readonly exitCode: 0 | 2;
    readonly stderr: readonly string[];
    readonly posted: Challenge | undefined;
    readonly posts: number;
    readonly startedAt: number;
    /** Clock when the Guard produced its verdict: first stderr write, or when `runGuard` returned. */
    readonly exitedAt: number;
  }

  /** Spends `elapsedMs` on the clock while the Guard reads its Binding, i.e. before the Challenge is made. */
  async function run(elapsedMs: number, relay: Relay): Promise<Run> {
    const clock = createVirtualClock(CHAOS_START_MS, false);
    const scripted = createScriptedNetwork(clock);
    let posted: Challenge | undefined;
    let posts = 0;
    let polls = 0;
    scripted.script(
      'https://relay.example/v1/challenges',
      {
        handler: (req) => {
          posts += 1;
          posted = (JSON.parse(req.body ?? '{}') as { challenge: Challenge }).challenge;
          return { status: 201, body: JSON.stringify({ id: CHAOS_CHALLENGE_ID }) };
        },
      },
      'POST',
    );
    scripted.script('https://api.telegram.org/', { status: 200, body: '{}' }, 'POST');

    const net: Network = {
      request: async (req) => {
        if (!(req.method === 'GET' && req.url.endsWith('/response'))) return scripted.request(req);
        const index = polls;
        polls += 1;
        if (posted === undefined) throw new Error('poll before any Challenge was posted');
        const hold = relay.holds[index];
        if (hold !== undefined) {
          await clock.advance(hold);
          return { status: 204, body: '', headers: {} };
        }
        if (relay.answerDelayMs === undefined) {
          await clock.advance(MAX_HOLD_MS);
          return { status: 204, body: '', headers: {} };
        }
        await clock.advance(relay.answerDelayMs);
        const signed = await signChallenge({ ownerKey: owner.signer, challenge: posted });
        if (!signed.ok) throw new Error('sign failed');
        return { status: 200, body: JSON.stringify({ jws: signed.value.jws }), headers: {} };
      },
    };

    const memory = createMemoryFs();
    memory.seedFile(`${CHAOS_STORE}/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }), 0o600);
    memory.seedFile(`${CHAOS_STORE}/${BINDING_FILE}`, bindingJson, 0o600);
    let spent = false;
    const fs: typeof memory = {
      ...memory,
      readFile: async (path, maxBytes) => {
        const text = await memory.readFile(path, maxBytes);
        if (!spent && path.endsWith(BINDING_FILE)) {
          spent = true;
          await clock.advance(elapsedMs);
        }
        return text;
      },
    };

    const proc = createFakeProcess({ env: CHAOS_ENV, argv: ['--assume-sensitive'] });
    let stderrAt: number | undefined;
    const deps: GuardDeps = {
      clock,
      net,
      fs,
      stdin: createFakeStdin([CHAOS_SENSITIVE_CALL]),
      proc: {
        ...proc,
        stderr: (text: string) => {
          stderrAt ??= clock.now();
          proc.stderr(text);
        },
      },
      random: (n) => new Uint8Array(n),
    };

    const exitCode = await runGuard(deps);
    return {
      exitCode,
      stderr: proc.stderrText,
      posted,
      posts,
      startedAt: CHAOS_START_MS,
      exitedAt: stderrAt ?? clock.now(),
    };
  }

  it('posts a Challenge of floor(budget) seconds, never above 280, and exits within 290 s', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 270_000 }), arbRelay, async (elapsedMs, relay) => {
        const result = await run(elapsedMs, relay);
        expect(result.posted).toBeDefined();
        const lifetimeMs = result.posted!.expiresAt - (result.startedAt + elapsedMs);
        expect(lifetimeMs % 1000).toBe(0);
        expect(lifetimeMs / 1000).toBe(280 - Math.ceil(elapsedMs / 1000));
        expect(lifetimeMs / 1000).toBeLessThanOrEqual(MAX_BUDGET_SECONDS);
        expect(lifetimeMs / 1000).toBeGreaterThanOrEqual(MIN_BUDGET_SECONDS);
        expect(result.exitedAt - result.startedAt).toBeLessThanOrEqual(HARD_LIMIT_MS);
        if (result.exitCode === 0) {
          // An allow needs the answer before the Challenge expired, which is never later than start + 280 s.
          expect(result.exitedAt).toBeLessThan(result.posted!.expiresAt);
          expect(result.exitedAt - result.startedAt).toBeLessThan(MAX_BUDGET_SECONDS * 1000);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  }, 300_000);

  it('creates no Challenge and exits 2 when less than 10 s of budget is left', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 270_001, max: HARD_LIMIT_MS }), arbRelay, async (elapsedMs, relay) => {
        const result = await run(elapsedMs, relay);
        expect(result.posts).toBe(0);
        expect(result.posted).toBeUndefined();
        expect(result.exitCode).toBe(2);
        if (elapsedMs < WATCHDOG_MS) expect(result.stderr).toEqual([`${denyReason('time_budget')}\n`]);
        expect(result.exitedAt - result.startedAt).toBeLessThanOrEqual(HARD_LIMIT_MS);
      }),
      { numRuns: NUM_RUNS },
    );
  }, 300_000);
});
