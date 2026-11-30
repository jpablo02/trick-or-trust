// Unit tests for the `runGuard` flows (task 9.3): not-sensitive pass-through, timeouts, bad
// configuration, `--assume-sensitive`, deny output channels, wrapper parity, poll paths, watchdog.
import { issueBinding, signChallenge, signChallengeDecline, type Challenge } from '@trick-or-trust/seal';
import { beforeAll, describe, expect, it } from 'vitest';
import { actionHash } from './cooldown.js';
import { denyReason, type DenyCode } from './core/deny.js';
import { NetworkError, type GuardDeps, type Network, type Stdin } from './deps.js';
import { APPROVED_LINE, HARD_DEADLINE_MS, runGuard } from './guard.js';
import { AGENT_KEY_FILE, BINDING_FILE } from './keystore.js';
import {
  agentKey,
  attackerKey,
  createFakeProcess,
  createFakeStdin,
  createMemoryFs,
  createScriptedNetwork,
  createVirtualClock,
  ownerKey,
  type FakeProcess,
  type MemoryFs,
  type NetStep,
  type ScriptedNetwork,
  type TestKey,
  type VirtualClock,
} from './testing/index.js';

const START = 1_700_000_000_000;
const STORE = '/store';
const LOG = '/logs/guard.log';
const CHALLENGE_ID = 'A'.repeat(43);
const BOT_TOKEN = '123456:SECRET-TOKEN';
const ENV: Record<string, string> = {
  TTT_RELAY_ORIGIN: 'https://relay.example',
  TTT_WALLET_URL: 'https://wallet.example',
  TTT_TELEGRAM_BOT_TOKEN: BOT_TOKEN,
  TTT_TELEGRAM_CHAT_ID: '4242',
  TTT_AGENT_STORE: STORE,
  TTT_GUARD_LOG: LOG,
};
const SENSITIVE_TOOL = JSON.stringify({ tool_name: 'sendMessage', tool_input: { text: 'TOPSECRET' } });
const READ_ONLY_CALL = JSON.stringify({ tool_name: 'readFile', tool_input: { path: '/x' } });
const ASSUME = ['--assume-sensitive'];

let owner: TestKey;
let attacker: TestKey;
let agent: TestKey;

beforeAll(async () => {
  owner = await ownerKey();
  attacker = await attackerKey();
  agent = await agentKey();
});

/** One scripted answer to `GET .../response`. The last step repeats. */
interface PollStep {
  status?: number;
  body?: string;
  /** Answer with the Challenge signed by this key. */
  sign?: TestKey;
  /** Answer with a decline of the Challenge signed by this key. */
  decline?: TestKey;
  /** Fail like a dropped connection. */
  throwNet?: boolean;
  /** Never answer. */
  hang?: boolean;
  /** Move the clock this far before answering. */
  advanceMs?: number;
  /** Move the clock this far right after the guard has gone to sleep on the answer. */
  afterMs?: number;
}

interface Options {
  stdinText?: string;
  stdin?: Stdin;
  argv?: string[];
  env?: Record<string, string>;
  poll?: PollStep[];
  post?: NetStep;
  notify?: NetStep;
  opened?: string[];
}

interface Setup {
  deps: GuardDeps;
  fs: MemoryFs;
  proc: FakeProcess;
  clock: VirtualClock;
  scripted: ScriptedNetwork;
  polls: unknown[];
  pollStarted: Promise<void>;
}

type Request = Parameters<Network['request']>[0];

function setup(options: Options = {}): Setup {
  // No auto-advance: real crypto runs on the thread pool and an idle loop would fire the timers.
  const clock = createVirtualClock(START, false);
  const scripted = createScriptedNetwork(clock);
  let challenge: Challenge | undefined;
  const steps = options.poll ?? [{ sign: owner }];
  const polls: Request[] = [];
  let started: () => void = () => {};
  const pollStarted = new Promise<void>((resolve) => {
    started = resolve;
  });

  if (options.post !== undefined) scripted.script('https://relay.example/v1/challenges', options.post, 'POST');
  scripted.script(
    'https://relay.example/v1/challenges',
    {
      handler: (req) => {
        challenge = (JSON.parse(req.body ?? '{}') as { challenge: Challenge }).challenge;
        return { status: 201, body: JSON.stringify({ id: CHALLENGE_ID }) };
      },
    },
    'POST',
  );
  if (options.notify !== undefined) scripted.script('https://api.telegram.org/', options.notify, 'POST');
  scripted.script('https://api.telegram.org/', { status: 200, body: '{}' }, 'POST');

  const net: Network = {
    request: async (req) => {
      if (!(req.method === 'GET' && req.url.endsWith('/response'))) return scripted.request(req);
      polls.push(req);
      started();
      const step = steps[Math.min(polls.length - 1, steps.length - 1)] as PollStep;
      if (step.hang === true) return new Promise<never>(() => {});
      if (step.advanceMs !== undefined) await clock.advance(step.advanceMs);
      if (step.afterMs !== undefined) {
        const ms = step.afterMs;
        setImmediate(() => void clock.advance(ms));
      }
      if (step.throwNet === true) throw new NetworkError('connect');
      if (step.decline !== undefined) {
        if (challenge === undefined) throw new Error('no challenge posted');
        const declined = await signChallengeDecline({ ownerKey: step.decline.signer, challenge });
        if (!declined.ok) throw new Error('sign failed');
        return { status: 200, body: JSON.stringify({ jws: declined.value.jws }), headers: {} };
      }
      if (step.sign !== undefined) {
        if (challenge === undefined) throw new Error('no challenge posted');
        const signed = await signChallenge({ ownerKey: step.sign.signer, challenge });
        if (!signed.ok) throw new Error('sign failed');
        return { status: 200, body: JSON.stringify({ jws: signed.value.jws }), headers: {} };
      }
      return { status: step.status ?? 200, body: step.body ?? '', headers: {} };
    },
  };

  const fs = createMemoryFs();
  fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }), 0o600);
  const opened = options.opened;
  const deviceFs: MemoryFs =
    opened === undefined
      ? fs
      : {
          ...fs,
          readFile: (p, m) => {
            opened.push(p);
            return fs.readFile(p, m);
          },
          exists: (p) => {
            opened.push(p);
            return fs.exists(p);
          },
          stat: (p) => {
            opened.push(p);
            return fs.stat(p);
          },
        };
  const proc = createFakeProcess({ env: options.env ?? ENV, argv: options.argv ?? ASSUME });
  const deps: GuardDeps = {
    clock,
    net,
    fs: deviceFs,
    stdin: options.stdin ?? createFakeStdin([options.stdinText ?? SENSITIVE_TOOL]),
    proc,
    random: (n) => new Uint8Array(n),
  };
  return { deps, fs, proc, clock, scripted, polls, pollStarted };
}

async function bind(fs: MemoryFs): Promise<void> {
  const issued = await issueBinding(
    { ownerKey: owner.signer, agentDid: agent.did, expiresAt: START + 10 * 86_400_000 },
    { clock: () => START },
  );
  if (!issued.ok) throw new Error('issue failed');
  fs.seedFile(`${STORE}/${BINDING_FILE}`, JSON.stringify({ v: 1, credential: issued.value.credential }), 0o600);
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await new Promise<void>((r) => setImmediate(r));
};

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 3000 && !condition(); i += 1) await new Promise<void>((r) => setTimeout(r, 1));
  if (!condition()) throw new Error('condition not reached');
}

/** Starts the guard and exposes whether it has finished. */
function start(s: Setup): { result: Promise<0 | 2>; settled: () => boolean } {
  let done = false;
  const result = runGuard(s.deps).then((code) => {
    done = true;
    return code;
  });
  return { result, settled: () => done };
}

function logEntries(fs: MemoryFs): Record<string, unknown>[] {
  return (fs.read(LOG) ?? '')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

/** Asserts exit 2 with exactly one reason on stderr, nothing on stdout, and the same reason in the log. */
function expectDenied(s: Setup, code: 0 | 2, deny: DenyCode, names?: readonly string[]): void {
  const reason = denyReason(deny, names);
  expect(code).toBe(2);
  expect(s.proc.stdoutText).toEqual([]);
  expect(s.proc.stderrText).toEqual([`${reason}\n`]);
  expect(s.proc.stderrText.join('')).not.toContain(BOT_TOKEN);
}

describe('runGuard: not-sensitive calls', () => {
  it.each([
    ['a broken env file', { TTT_GUARD_ENV_FILE: '/cfg/guard.env' }, 'this is not a setting line'],
    ['no configuration at all', {}, undefined],
  ])('exits 0 without I/O or log entry with %s', async (_name, env, envFile) => {
    const opened: string[] = [];
    const s = setup({ stdinText: READ_ONLY_CALL, argv: [], env, opened });
    if (envFile !== undefined) s.fs.seedFile('/cfg/guard.env', envFile);

    expect(await runGuard(s.deps)).toBe(0);

    expect(s.scripted.requests).toEqual([]);
    expect(s.polls).toEqual([]);
    expect(opened).toEqual([]);
    expect(s.fs.calls['appendFile']).toBeUndefined();
    expect(s.fs.read(LOG)).toBeUndefined();
    expect(s.proc.stdoutText).toEqual([]);
    expect(s.proc.stderrText).toEqual([]);
  });
});

describe('runGuard: input timeout', () => {
  it('denies with input_timeout after 5 s of silence, without network or log', async () => {
    const s = setup({ stdin: createFakeStdin([], { hang: true }), argv: [], env: {} });
    const run = start(s);

    await flush();
    await s.clock.advance(4999);
    await flush();
    expect(run.settled()).toBe(false);
    await s.clock.advance(1);

    expectDenied(s, await run.result, 'input_timeout');
    expect(s.scripted.requests).toEqual([]);
    expect(s.fs.read(LOG)).toBeUndefined();
    expect(s.clock.pending()).toBe(0);
  });
});

describe('runGuard: 5 s step timeouts', () => {
  it('denies with relay_unavailable when posting the Challenge takes 5 s', async () => {
    const s = setup({ post: { drop: 'timeout' } });
    await bind(s.fs);
    const run = start(s);

    await waitFor(() => s.scripted.requests.length >= 1);
    expect(s.scripted.requests[0]?.timeoutMs).toBe(5000);
    await s.clock.advance(4999);
    await flush();
    expect(run.settled()).toBe(false);
    await s.clock.advance(1);

    expectDenied(s, await run.result, 'relay_unavailable');
    expect(s.scripted.requests.some((r) => r.url.startsWith('https://api.telegram.org/'))).toBe(false);
    expect(logEntries(s.fs)).toMatchObject([{ decision: 'deny', challengeId: '' }]);
  });

  it('denies with notify_failed when the Telegram send takes 5 s', async () => {
    const s = setup({ notify: { drop: 'timeout' } });
    await bind(s.fs);
    const run = start(s);

    await waitFor(() => s.scripted.requests.some((r) => r.url.startsWith('https://api.telegram.org/')));
    const telegram = s.scripted.requests.find((r) => r.url.startsWith('https://api.telegram.org/'));
    expect(telegram?.timeoutMs).toBe(5000);
    await s.clock.advance(5000);
    // The history line is awaited and is capped at 3 s; its send times out too.
    await waitFor(() => s.scripted.requests.filter((r) => r.url.startsWith('https://api.telegram.org/')).length >= 2);
    await s.clock.advance(3000);

    expectDenied(s, await run.result, 'notify_failed');
    expect(s.polls).toEqual([]);
    expect(logEntries(s.fs)).toMatchObject([{ decision: 'deny', challengeId: CHALLENGE_ID }]);
  });
});

describe('runGuard: bad configuration', () => {
  const without = (name: string): Record<string, string> => {
    const copy = { ...ENV };
    delete copy[name];
    return copy;
  };

  it.each([
    ['a missing setting', without('TTT_RELAY_ORIGIN'), undefined, 'config_missing', ['TTT_RELAY_ORIGIN']],
    ['an http relay origin', { ...ENV, TTT_RELAY_ORIGIN: 'http://relay.example' }, undefined, 'relay_origin_insecure', undefined],
    ['a broken env file', { ...ENV, TTT_GUARD_ENV_FILE: '/cfg/guard.env' }, 'garbage line', 'env_file_invalid', undefined],
  ] as const)('sends no Relay request with %s', async (_name, env, envFile, code, names) => {
    const s = setup({ env });
    if (envFile !== undefined) s.fs.seedFile('/cfg/guard.env', envFile);
    await bind(s.fs);

    expectDenied(s, await runGuard(s.deps), code, names);

    expect(s.scripted.requests).toEqual([]);
    expect(s.polls).toEqual([]);
    expect(logEntries(s.fs)).toMatchObject([{ decision: 'deny', tool: 'sendMessage', reason: denyReason(code, names) }]);
  });
});

describe('runGuard: --assume-sensitive and the Policy file', () => {
  it.each([
    ['invalid', 'not json', ['--assume-sensitive'], { ...ENV, TTT_GUARD_POLICY: '/p/policy.json' }],
    ['missing', undefined, ['--assume-sensitive', '--policy', '/p/missing.json'], ENV],
  ] as const)('never opens a %s Policy file', async (_name, content, argv, env) => {
    const opened: string[] = [];
    const s = setup({ argv: [...argv], env, opened });
    if (content !== undefined) s.fs.seedFile('/p/policy.json', content);
    await bind(s.fs);

    expect(await runGuard(s.deps)).toBe(0);

    expect(opened.filter((p) => p.startsWith('/p/'))).toEqual([]);
    expect(s.proc.stderrText).toEqual([`${APPROVED_LINE}\n`]);
  });

  it('in Policy mode an invalid Policy file denies before any config, network or log', async () => {
    const s = setup({ argv: [], env: { ...ENV, TTT_GUARD_POLICY: '/p/policy.json' } });
    s.fs.seedFile('/p/policy.json', 'not json');

    expectDenied(s, await runGuard(s.deps), 'policy_invalid');
    expect(s.scripted.requests).toEqual([]);
    expect(s.fs.read(LOG)).toBeUndefined();
  });
});

describe('runGuard: same decision from the three config wrappers', () => {
  // IDE and CLI run the bare command; Crew adds --assume-sensitive. A sensitive tool is sensitive in both modes.
  const wrappers = [
    ['Kiro IDE', [] as string[]],
    ['Kiro CLI', [] as string[]],
    ['Kiro Crew', ASSUME],
  ] as const;

  it.each(wrappers)('%s allows an Owner-signed call and denies a masked one alike', async (_name, argv) => {
    const approved = setup({ argv: [...argv], poll: [{ sign: owner }] });
    await bind(approved.fs);
    expect(await runGuard(approved.deps)).toBe(0);
    expect(approved.proc.stdoutText).toEqual([]);
    expect(approved.proc.stderrText).toEqual([`${APPROVED_LINE}\n`]);
    expect(logEntries(approved.fs)).toMatchObject([{ decision: 'allow', tool: 'sendMessage' }]);

    const masked = setup({ argv: [...argv], poll: [{ sign: attacker }] });
    await bind(masked.fs);
    expectDenied(masked, await runGuard(masked.deps), 'signature_mismatch');
    expect(logEntries(masked.fs)).toMatchObject([{ decision: 'deny', tool: 'sendMessage' }]);
  });
});

describe('runGuard: poll paths', () => {
  it('asks again at once after 204, with no pause', async () => {
    const s = setup({ poll: [{ status: 204 }, { status: 204 }, { sign: owner }] });
    await bind(s.fs);

    expect(await runGuard(s.deps)).toBe(0);

    expect(s.polls).toHaveLength(3);
    expect(s.clock.sleeps).not.toContain(1000);
  });

  it('pauses 1 s after 503 and 429, then accepts the answer', async () => {
    const s = setup({ poll: [{ status: 503, afterMs: 1000 }, { status: 429, afterMs: 1000 }, { sign: owner }] });
    await bind(s.fs);

    expect(await runGuard(s.deps)).toBe(0);

    expect(s.polls).toHaveLength(3);
    expect(s.clock.sleeps.filter((ms) => ms === 1000)).toHaveLength(2);
  });

  it('denies with relay_unreachable after 10 s of continuous transport errors', async () => {
    const s = setup({ poll: [{ throwNet: true, afterMs: 1000 }] });
    await bind(s.fs);

    expectDenied(s, await runGuard(s.deps), 'relay_unreachable');

    expect(s.polls).toHaveLength(11);
    expect(logEntries(s.fs)).toMatchObject([{ decision: 'deny', challengeId: CHALLENGE_ID }]);
  });

  it('denies with owner_no_answer on 410', async () => {
    const s = setup({ poll: [{ status: 410 }] });
    await bind(s.fs);

    expectDenied(s, await runGuard(s.deps), 'owner_no_answer');
    expect(s.polls).toHaveLength(1);
  });

  it('denies with owner_no_answer when 204 lasts until the poll deadline', async () => {
    const s = setup({ poll: [{ status: 204, advanceMs: 28_000 }] });
    await bind(s.fs);

    expectDenied(s, await runGuard(s.deps), 'owner_no_answer');
    expect(s.polls).toHaveLength(10);
  });

  it('treats a malformed 200 body as final relay_bad_answer', async () => {
    const s = setup({ poll: [{ status: 200, body: '{"nope":1}' }, { sign: owner }] });
    await bind(s.fs);

    expectDenied(s, await runGuard(s.deps), 'relay_bad_answer');
    expect(s.polls).toHaveLength(1);
  });
});

describe('runGuard: watchdog', () => {
  it('denies with internal_timeout at 288 s when the Relay never answers', async () => {
    expect(HARD_DEADLINE_MS).toBe(288_000);
    const s = setup({ poll: [{ hang: true }] });
    await bind(s.fs);
    const run = start(s);

    await s.pollStarted;
    await s.clock.advance(287_999);
    await flush();
    expect(run.settled()).toBe(false);
    await s.clock.advance(1);

    expectDenied(s, await run.result, 'internal_timeout');
    expect(logEntries(s.fs)).toMatchObject([{ decision: 'deny', challengeId: CHALLENGE_ID }]);
    expect(s.clock.pending()).toBe(0);
  });
});

const DENIALS = `${STORE}/retry-denials.json`;
const SENSITIVE_HASH = actionHash('sendMessage', { text: 'TOPSECRET' });

const recordedHashes = (fs: MemoryFs): string[] => {
  const text = fs.read(DENIALS);
  return text === undefined ? [] : (JSON.parse(text) as { entries: { h: string }[] }).entries.map((e) => e.h);
};

describe('runGuard: signed decline', () => {
  it('a valid decline denies with owner_declined on the first poll and records the denial', async () => {
    const s = setup({ poll: [{ decline: owner }] });
    await bind(s.fs);

    expectDenied(s, await runGuard(s.deps), 'owner_declined');

    expect(s.polls).toHaveLength(1);
    expect(s.clock.now() - START).toBeLessThan(5000);
    expect(recordedHashes(s.fs)).toEqual([SENSITIVE_HASH]);
    expect(logEntries(s.fs)).toMatchObject([{ decision: 'deny', reason: denyReason('owner_declined') }]);
  });

  it('a decline signed by another key is ignored: no more polls, owner_no_answer at the deadline', async () => {
    const s = setup({ poll: [{ decline: attacker }, { sign: owner }] });
    await bind(s.fs);
    const run = start(s);

    await waitFor(() => s.polls.length >= 1);
    await flush();
    expect(run.settled()).toBe(false);
    await s.clock.advance(279_999);
    await flush();
    expect(run.settled()).toBe(false);
    await s.clock.advance(1);

    expectDenied(s, await run.result, 'owner_no_answer');
    expect(s.polls).toHaveLength(1);
    expect(recordedHashes(s.fs)).toEqual([SENSITIVE_HASH]);
  });

  it('an expired decline is ignored and ends with owner_no_answer', async () => {
    // The Relay answers after the Challenge expired (280 s), so the Seal rejects the decline.
    const s = setup({ poll: [{ decline: owner, advanceMs: 280_500 }] });
    await bind(s.fs);

    expectDenied(s, await runGuard(s.deps), 'owner_no_answer');

    expect(s.polls).toHaveLength(1);
    expect(s.proc.stderrText.join('')).not.toContain(denyReason('owner_declined'));
  });

  it('an Owner approval still exits 0 and records nothing', async () => {
    const s = setup({ poll: [{ sign: owner }] });
    await bind(s.fs);

    expect(await runGuard(s.deps)).toBe(0);

    expect(s.proc.stderrText).toEqual([`${APPROVED_LINE}\n`]);
    expect(s.fs.read(DENIALS)).toBeUndefined();
  });
});

describe('runGuard: which denials start a cooldown', () => {
  it.each([
    ['owner_no_answer', (): PollStep => ({ status: 410 }), true],
    ['signature_mismatch', (): PollStep => ({ sign: attacker }), true],
    ['relay_bad_answer', (): PollStep => ({ status: 200, body: '{"nope":1}' }), false],
  ] as const)('%s', async (code, step, recorded) => {
    const s = setup({ poll: [step()] });
    await bind(s.fs);

    expectDenied(s, await runGuard(s.deps), code);

    expect(recordedHashes(s.fs)).toEqual(recorded ? [SENSITIVE_HASH] : []);
  });

  it('relay_rejected (Relay fault) is not recorded', async () => {
    const s = setup({ post: { status: 500, body: '{}' } });
    await bind(s.fs);

    expect(await runGuard(s.deps)).toBe(2);

    expect(s.proc.stderrText.join('')).toContain(denyReason('relay_rejected'));
    expect(s.fs.read(DENIALS)).toBeUndefined();
  });

  it('notify_failed is not recorded', async () => {
    const s = setup({ notify: { status: 500, body: '{}' } });
    await bind(s.fs);

    expectDenied(s, await runGuard(s.deps), 'notify_failed');
    expect(s.fs.read(DENIALS)).toBeUndefined();
  });

  it('a config failure is not recorded', async () => {
    const s = setup({ env: { ...ENV, TTT_RELAY_ORIGIN: 'http://relay.example' } });
    await bind(s.fs);

    expectDenied(s, await runGuard(s.deps), 'relay_origin_insecure');
    expect(s.fs.read(DENIALS)).toBeUndefined();
  });

  it('retry_cooldown refuses without network and leaves the file unchanged', async () => {
    const s = setup();
    await bind(s.fs);
    const seeded = JSON.stringify({ version: 1, entries: [{ h: SENSITIVE_HASH, at: START - 1000 }] });
    s.fs.seedFile(DENIALS, seeded, 0o600);

    expectDenied(s, await runGuard(s.deps), 'retry_cooldown');

    expect(s.scripted.requests).toEqual([]);
    expect(s.fs.read(DENIALS)).toBe(seeded);
  });

  it('owner_paused refuses without network and leaves the file unchanged', async () => {
    const s = setup();
    await bind(s.fs);
    const entries = [1, 2, 3].map((n) => ({ h: n.toString(16).padStart(64, '0'), at: START - n * 1000 }));
    const seeded = JSON.stringify({ version: 1, entries });
    s.fs.seedFile(DENIALS, seeded, 0o600);

    expectDenied(s, await runGuard(s.deps), 'owner_paused');

    expect(s.scripted.requests).toEqual([]);
    expect(s.fs.read(DENIALS)).toBe(seeded);
  });

  it('a failing write of the record does not change the denial', async () => {
    const s = setup({ poll: [{ status: 410 }] });
    await bind(s.fs);
    s.fs.fail('writeFileAtomic');

    expectDenied(s, await runGuard(s.deps), 'owner_no_answer');
  });
});

describe('runGuard: approval line (Requirement 12)', () => {
  it('writes the line once on stderr and exits 0 for an approved sensitive call', async () => {
    const s = setup({ poll: [{ sign: owner }] });
    await bind(s.fs);

    expect(await runGuard(s.deps)).toBe(0);

    expect(s.proc.stdoutText).toEqual([]);
    expect(s.proc.stderrText).toEqual([`${APPROVED_LINE}\n`]);
    expect(logEntries(s.fs)).toMatchObject([{ decision: 'allow' }]);
  });

  it('writes the line after the log entry was appended', async () => {
    const s = setup({ poll: [{ sign: owner }] });
    await bind(s.fs);
    const events: string[] = [];
    const deps: GuardDeps = {
      ...s.deps,
      fs: {
        ...s.deps.fs,
        appendFile: async (p, d, m) => {
          await s.fs.appendFile(p, d, m);
          events.push('append');
        },
      },
      proc: {
        ...s.proc,
        stderr: (text) => {
          events.push('stderr');
          s.proc.stderr(text);
        },
      },
    };

    expect(await runGuard(deps)).toBe(0);

    expect(events).toEqual(['append', 'stderr']);
  });

  it('writes the deny text and not the approval line when the log append fails', async () => {
    const s = setup({ poll: [{ sign: owner }] });
    await bind(s.fs);
    s.fs.fail('appendFile');

    expectDenied(s, await runGuard(s.deps), 'log_unavailable');
    expect(s.proc.stderrText.join('')).not.toContain(APPROVED_LINE);
  });

  it.each([
    ['declined', (): PollStep => ({ decline: owner })],
    ['expired', (): PollStep => ({ sign: owner, advanceMs: 280_500 })],
    ['mismatched', (): PollStep => ({ sign: attacker })],
  ])('writes no approval line for a %s answer', async (_name, step) => {
    const s = setup({ poll: [step()] });
    await bind(s.fs);

    expect(await runGuard(s.deps)).toBe(2);

    expect(s.proc.stdoutText).toEqual([]);
    expect(s.proc.stderrText).toHaveLength(1);
    expect(s.proc.stderrText.join('')).not.toContain(APPROVED_LINE);
  });

  it.each([
    ['a non-sensitive call', READ_ONLY_CALL, [] as string[]],
    ['a --check-paths call', JSON.stringify({ tool_name: 'fs_read', tool_input: { path: '/work/readme.md' } }), ['--check-paths=fs_read']],
  ])('writes nothing to stdout or stderr for %s', async (_name, stdinText, argv) => {
    const s = setup({ stdinText, argv });

    expect(await runGuard(s.deps)).toBe(0);

    expect(s.proc.stdoutText).toEqual([]);
    expect(s.proc.stderrText).toEqual([]);
  });

  it('still exits 0 when writing to stderr throws', async () => {
    const s = setup({ poll: [{ sign: owner }] });
    await bind(s.fs);
    const deps: GuardDeps = {
      ...s.deps,
      proc: {
        ...s.proc,
        stderr: () => {
          throw new Error('EPIPE');
        },
      },
    };

    expect(await runGuard(deps)).toBe(0);
    expect(logEntries(s.fs)).toMatchObject([{ decision: 'allow' }]);
  });
});
