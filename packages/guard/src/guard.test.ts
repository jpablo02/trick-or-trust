import { issueBinding, signChallenge, type Challenge } from '@trick-or-trust/seal';
import { beforeAll, describe, expect, it } from 'vitest';
import { denyReason } from './core/deny.js';
import type { GuardDeps, Network } from './deps.js';
import { APPROVED_LINE, COOLDOWN_CODES, runGuard } from './guard.js';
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
  type ScriptedNetwork,
  type TestKey,
} from './testing/index.js';

const START = 1_700_000_000_000;
const STORE = '/store';
const LOG = '/logs/guard.log';
const CHALLENGE_ID = 'A'.repeat(43);
const BOT_TOKEN = '123456:SECRET-TOKEN';
const ENV = {
  TTT_RELAY_ORIGIN: 'https://relay.example',
  TTT_WALLET_URL: 'https://wallet.example',
  TTT_TELEGRAM_BOT_TOKEN: BOT_TOKEN,
  TTT_TELEGRAM_CHAT_ID: '4242',
  TTT_AGENT_STORE: STORE,
  TTT_GUARD_LOG: LOG,
};
const SENSITIVE_CALL = JSON.stringify({ tool_name: 'fs_write', tool_input: { path: '/etc/passwd', content: 'TOPSECRET' } });

let owner: TestKey;
let attacker: TestKey;
let agent: TestKey;

beforeAll(async () => {
  owner = await ownerKey();
  attacker = await attackerKey();
  agent = await agentKey();
});

interface Setup {
  deps: GuardDeps;
  fs: MemoryFs;
  proc: FakeProcess;
  scripted: ScriptedNetwork;
}

/** The Owner's phone: answers the posted Challenge by signing it with `signer`. */
function setup(stdin: string, signer: TestKey, argv: string[] = ['--assume-sensitive'], env: Record<string, string> = ENV): Setup {
  // No auto-advance: real crypto runs on the thread pool and an idle loop would fire the timers.
  const clock = createVirtualClock(START, false);
  const scripted = createScriptedNetwork(clock);
  let challenge: Challenge | undefined;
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
  scripted.script('https://api.telegram.org/', { status: 200, body: '{}' }, 'POST');
  const net: Network = {
    request: async (req) => {
      if (req.method === 'GET' && req.url.endsWith('/response') && challenge !== undefined) {
        const signed = await signChallenge({ ownerKey: signer.signer, challenge });
        if (!signed.ok) throw new Error('sign failed');
        return { status: 200, body: JSON.stringify({ jws: signed.value.jws }), headers: {} };
      }
      return scripted.request(req);
    },
  };
  const fs = createMemoryFs();
  fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }), 0o600);
  const proc = createFakeProcess({ env, argv });
  const deps: GuardDeps = {
    clock,
    net,
    fs,
    stdin: createFakeStdin([stdin]),
    proc,
    random: (n) => new Uint8Array(n),
  };
  return { deps, fs, proc, scripted };
}

async function bind(fs: MemoryFs): Promise<void> {
  const issued = await issueBinding(
    { ownerKey: owner.signer, agentDid: agent.did, expiresAt: START + 10 * 86_400_000 },
    { clock: () => START },
  );
  if (!issued.ok) throw new Error('issue failed');
  fs.seedFile(`${STORE}/${BINDING_FILE}`, JSON.stringify({ v: 1, credential: issued.value.credential }), 0o600);
}

describe('runGuard', () => {
  it('allows a sensitive call approved with the Owner key, and logs it without tool_input', async () => {
    const s = setup(SENSITIVE_CALL, owner);
    await bind(s.fs);

    expect(await runGuard(s.deps)).toBe(0);

    expect(s.proc.stdoutText).toEqual([]);
    expect(s.proc.stderrText).toEqual([`${APPROVED_LINE}\n`]);
    const telegram = s.scripted.requests.find((r) => r.url.startsWith('https://api.telegram.org/'));
    expect(telegram?.body).toContain('\\nhttps://wallet.example/#/approve?');
    const line = JSON.parse(s.fs.read(LOG)?.trim() ?? '{}') as Record<string, unknown>;
    expect(line).toMatchObject({ decision: 'allow', tool: 'fs_write', challengeId: CHALLENGE_ID, reason: '' });
    expect(s.fs.read(LOG)).not.toContain('TOPSECRET');
  });

  it('denies a response signed by another key and never leaks the bot token', async () => {
    const s = setup(SENSITIVE_CALL, attacker);
    await bind(s.fs);

    expect(await runGuard(s.deps)).toBe(2);

    expect(s.proc.stdoutText).toEqual([]);
    expect(s.proc.stderrText).toEqual([`${denyReason('signature_mismatch')}\n`]);
    expect(JSON.parse(s.fs.read(LOG)?.trim() ?? '{}')).toMatchObject({ decision: 'deny' });
    expect(s.proc.stderrText.join('') + (s.fs.read(LOG) ?? '')).not.toContain(BOT_TOKEN);
  });

  it('lets a read-only call through without config, network or log', async () => {
    const call = JSON.stringify({ tool_name: 'readFile', tool_input: { path: '/x' } });
    const s = setup(call, owner, [], {});

    expect(await runGuard(s.deps)).toBe(0);

    expect(s.scripted.requests).toEqual([]);
    expect(s.fs.read(LOG)).toBeUndefined();
    expect(s.proc.stderrText).toEqual([]);
  });

  it('denies when the log cannot be written, even after a valid approval', async () => {
    const s = setup(SENSITIVE_CALL, owner);
    await bind(s.fs);
    s.fs.fail('appendFile');

    expect(await runGuard(s.deps)).toBe(2);
    expect(s.proc.stderrText).toEqual([`${denyReason('log_unavailable')}\n`]);
  });
});

describe('COOLDOWN_CODES', () => {
  it('lists only the denials that follow an Owner request', () => {
    expect([...COOLDOWN_CODES].sort()).toEqual(
      ['owner_declined', 'owner_no_answer', 'response_expired', 'response_mismatch', 'response_rejected', 'signature_mismatch'].sort(),
    );
  });

  it.each(['relay_unavailable', 'relay_unreachable', 'notify_failed', 'retry_cooldown', 'owner_paused', 'time_budget'] as const)(
    '%s does not start a cooldown',
    (code) => {
      expect(COOLDOWN_CODES).not.toContain(code);
    },
  );
});
