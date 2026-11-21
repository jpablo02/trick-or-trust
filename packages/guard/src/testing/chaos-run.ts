// Test support only. Runs `runGuard` against a scripted Network whose poll answers come from a chaos
// script. The virtual clock does not auto-advance: real crypto runs on the thread pool, and an idle
// event loop would otherwise fire the timers early (same pattern as guard.flows.test.ts).
import { issueBinding, signChallenge, type Challenge } from '@trick-or-trust/seal';
import { NetworkError, type GuardDeps, type Network } from '../deps.js';
import { runGuard } from '../guard.js';
import { AGENT_KEY_FILE, BINDING_FILE } from '../keystore.js';
import { createVirtualClock, type VirtualClock } from './clock.js';
import { createMemoryFs, type MemoryFs } from './fs.js';
import { createFakeProcess, createFakeStdin, type FakeProcess } from './io.js';
import { agentKey, attackerKey, ownerKey, type TestKey } from './keys.js';
import { createScriptedNetwork, type NetRequest, type NetStep, type ScriptedNetwork } from './network.js';
import type { DeliveredAnswer } from './oracle.js';
import type { ChaosAnswer, ChaosScript } from './relay-chaos.js';

export const CHAOS_START_MS = 1_700_000_000_000;
export const CHAOS_STORE = '/store';
export const CHAOS_LOG = '/logs/guard.log';
export const CHAOS_CHALLENGE_ID = 'A'.repeat(43);
export const CHAOS_BOT_TOKEN = '123456:SECRET-TOKEN';
export const CHAOS_ENV: Readonly<Record<string, string>> = {
  TTT_RELAY_ORIGIN: 'https://relay.example',
  TTT_WALLET_URL: 'https://wallet.example',
  TTT_TELEGRAM_BOT_TOKEN: CHAOS_BOT_TOKEN,
  TTT_TELEGRAM_CHAT_ID: '4242',
  TTT_AGENT_STORE: CHAOS_STORE,
  TTT_GUARD_LOG: CHAOS_LOG,
};
export const CHAOS_SENSITIVE_CALL = JSON.stringify({
  tool_name: 'sendMessage',
  tool_input: { text: 'TOPSECRET' },
});

export interface ChaosRunOptions {
  /** Poll answers, in order. The last answer repeats. */
  readonly script: ChaosScript;
  readonly argv?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly stdinText?: string;
  /** Write a valid Binding for the agent into the store (default true). */
  readonly bound?: boolean;
  /** Script for `POST /v1/challenges` (default: 201 with `CHAOS_CHALLENGE_ID`). */
  readonly post?: NetStep;
  /** Script for the Telegram send (default: 200). */
  readonly notify?: NetStep;
  /** Runs after the store is seeded and before the Guard starts. Use it to corrupt files or arm Fs faults. */
  readonly setup?: (fs: MemoryFs) => void;
  /** Builds the Challenge that the 'other' target and embed answers refer to (default: a different nonce). */
  readonly otherChallenge?: (posted: Challenge) => Challenge;
}

export interface ChaosRunResult {
  readonly exitCode: 0 | 2;
  readonly stderr: readonly string[];
  readonly stdout: readonly string[];
  /** Parsed lines of the decision log. */
  readonly log: readonly Record<string, unknown>[];
  /** Every request the Guard made, including polls. */
  readonly requests: readonly NetRequest[];
  /** The Challenge the Guard posted, if it got that far. */
  readonly posted: Challenge | undefined;
  /** What the Relay handed back on each poll, with the clock at that moment. */
  readonly delivered: readonly DeliveredAnswer[];
  readonly clock: VirtualClock;
  readonly fs: MemoryFs;
  readonly proc: FakeProcess;
  readonly keys: { readonly owner: TestKey; readonly attacker: TestKey; readonly agent: TestKey };
}

/** Time the poll loop waits after 429, 5xx or a transport error (see `nextPollAction`). */
const PAUSE_MS = 1000;
/** How long a real Relay holds a poll that has no answer yet. */
const RELAY_HOLD_MS = 25_000;

function otherChallenge(posted: Challenge): Challenge {
  return { ...posted, nonce: `other-${posted.nonce}` };
}

async function signWith(key: TestKey, challenge: Challenge): Promise<string> {
  const signed = await signChallenge({ ownerKey: key.signer, challenge });
  if (!signed.ok) throw new Error('sign failed');
  return signed.value.jws;
}

interface Reply {
  readonly status: number;
  readonly body: string;
}

async function materialize(
  answer: Exclude<ChaosAnswer, { kind: 'drop' }>,
  posted: Challenge,
  keys: ChaosRunResult['keys'],
  otherOf: (posted: Challenge) => Challenge,
): Promise<Reply> {
  switch (answer.kind) {
    case 'raw':
      return { status: answer.status, body: answer.body };
    case 'forged':
      return { status: 200, body: JSON.stringify({ jws: answer.jws }) };
    case 'signed': {
      const target = answer.target === 'posted' ? posted : otherOf(posted);
      const key = answer.signer === 'owner' ? keys.owner : keys.attacker;
      return { status: 200, body: JSON.stringify({ jws: await signWith(key, target) }) };
    }
    case 'embed': {
      const other = otherOf(posted);
      const body: Record<string, unknown> = {};
      if (answer.embed !== 'ownerKey') body['challenge'] = other;
      if (answer.embed !== 'challenge') body['ownerKey'] = keys.owner.publicJwk;
      if (answer.withJws === 'attacker-posted') body['jws'] = await signWith(keys.attacker, posted);
      if (answer.withJws === 'owner-other') body['jws'] = await signWith(keys.owner, other);
      return { status: answer.status, body: JSON.stringify(body) };
    }
  }
}

const delayOf = (answer: ChaosAnswer): number => (answer.kind === 'drop' ? 0 : answer.delayMs);

/** Runs the Guard once against the script and reports everything that came out. */
export async function runGuardWithChaos(options: ChaosRunOptions): Promise<ChaosRunResult> {
  if (options.script.length === 0) throw new Error('chaos script must not be empty');
  const keys = { owner: await ownerKey(), attacker: await attackerKey(), agent: await agentKey() };
  const clock = createVirtualClock(CHAOS_START_MS, false);
  const scripted: ScriptedNetwork = createScriptedNetwork(clock);
  let posted: Challenge | undefined;
  const delivered: DeliveredAnswer[] = [];
  const requests: NetRequest[] = [];
  let polls = 0;

  if (options.post !== undefined) scripted.script('https://relay.example/v1/challenges', options.post, 'POST');
  scripted.script(
    'https://relay.example/v1/challenges',
    {
      handler: (req) => {
        posted = (JSON.parse(req.body ?? '{}') as { challenge: Challenge }).challenge;
        return { status: 201, body: JSON.stringify({ id: CHAOS_CHALLENGE_ID }) };
      },
    },
    'POST',
  );
  if (options.notify !== undefined) scripted.script('https://api.telegram.org/', options.notify, 'POST');
  scripted.script('https://api.telegram.org/', { status: 200, body: '{}' }, 'POST');

  const net: Network = {
    request: async (req) => {
      requests.push(req);
      if (!(req.method === 'GET' && req.url.endsWith('/response'))) return scripted.request(req);
      const repeated = polls >= options.script.length;
      const answer = options.script[Math.min(polls, options.script.length - 1)] as ChaosAnswer;
      polls += 1;
      if (posted === undefined) throw new Error('poll before any Challenge was posted');
      // A real Relay holds an empty poll (204) for about 25 s. A zero-delay 204, or a short one that
      // repeats forever, would barely move the clock and the Guard would keep polling, so those get
      // that hold (capped at the poll timeout). A scripted, non-repeated 204 keeps its own delay.
      const scriptedDelay = delayOf(answer);
      const empty = (answer.kind === 'raw' || answer.kind === 'embed') && answer.status === 204;
      const delay =
        empty && (scriptedDelay === 0 || repeated) && scriptedDelay < RELAY_HOLD_MS
          ? Math.min(RELAY_HOLD_MS, req.timeoutMs)
          : scriptedDelay;
      if (delay > req.timeoutMs) {
        await clock.advance(req.timeoutMs);
        delivered.push({ status: 0, body: '', at: clock.now() });
        schedulePause();
        throw new NetworkError('timeout');
      }
      if (delay > 0) await clock.advance(delay);
      if (answer.kind === 'drop') {
        delivered.push({ status: 0, body: '', at: clock.now() });
        schedulePause();
        throw new NetworkError('connect');
      }
      const reply = await materialize(answer, posted, keys, options.otherChallenge ?? otherChallenge);
      delivered.push({ status: reply.status, body: reply.body, at: clock.now() });
      if (reply.status === 429 || reply.status >= 500) schedulePause();
      return { status: reply.status, body: reply.body, headers: {} };
    },
  };

  /** The Guard sleeps right after the answer; move the clock once it is asleep. */
  function schedulePause(): void {
    setImmediate(() => void clock.advance(PAUSE_MS));
  }

  const fs = createMemoryFs();
  fs.seedFile(`${CHAOS_STORE}/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: keys.agent.privateJwk }), 0o600);
  if (options.bound !== false) {
    const issued = await issueBinding(
      { ownerKey: keys.owner.signer, agentDid: keys.agent.did, expiresAt: CHAOS_START_MS + 10 * 86_400_000 },
      { clock: () => CHAOS_START_MS },
    );
    if (!issued.ok) throw new Error('issue failed');
    fs.seedFile(
      `${CHAOS_STORE}/${BINDING_FILE}`,
      JSON.stringify({ v: 1, credential: issued.value.credential }),
      0o600,
    );
  }

  options.setup?.(fs);

  const proc = createFakeProcess({ env: options.env ?? CHAOS_ENV, argv: options.argv ?? ['--assume-sensitive'] });
  const deps: GuardDeps = {
    clock,
    net,
    fs,
    stdin: createFakeStdin([options.stdinText ?? CHAOS_SENSITIVE_CALL]),
    proc,
    random: (n) => new Uint8Array(n),
  };

  const exitCode = await runGuard(deps);
  const log = (fs.read(CHAOS_LOG) ?? '')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  return {
    exitCode,
    stderr: proc.stderrText,
    stdout: proc.stdoutText,
    log,
    requests,
    posted,
    delivered,
    clock,
    fs,
    proc,
    keys,
  };
}
