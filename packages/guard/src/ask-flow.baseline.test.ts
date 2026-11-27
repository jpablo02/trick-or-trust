// Preservation baseline (gatekeeper spec, task 1.1). Pins, byte for byte, the exit code, the stderr and stdout text and the
// decision log line of the ask flow (`askOwner`, reached through `runGuard`) for each outcome. Task 5.1 adds evidence to
// the result of `askOwner` for the pay tool; none of the bytes below may change (Requirements 18.5, 22.16).
// Fixed keys, a virtual clock and a fixed Challenge_Id make every byte deterministic.
import { issueBinding, signChallenge, signChallengeDecline, type Challenge } from '@trick-or-trust/seal';
import { beforeAll, describe, expect, it } from 'vitest';
import { NetworkError, type GuardDeps, type Network } from './deps.js';
import { runGuard } from './guard.js';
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
  type NetStep,
  type TestKey,
} from './testing/index.js';

const START = 1_700_000_000_000;
const STORE = '/store';
const LOG = '/logs/guard.log';
const CHALLENGE_ID = 'A'.repeat(43);
const ENV: Record<string, string> = {
  TTT_RELAY_ORIGIN: 'https://relay.example',
  TTT_WALLET_URL: 'https://wallet.example',
  TTT_TELEGRAM_BOT_TOKEN: '123456:SECRET-TOKEN',
  TTT_TELEGRAM_CHAT_ID: '4242',
  TTT_AGENT_STORE: STORE,
  TTT_GUARD_LOG: LOG,
};
const CALL = JSON.stringify({ tool_name: 'sendMessage', tool_input: { text: 'TOPSECRET', to: 'x' } });

let owner: TestKey;
let attacker: TestKey;
let agent: TestKey;

beforeAll(async () => {
  owner = await ownerKey();
  attacker = await attackerKey();
  agent = await agentKey();
});

interface Scenario {
  /** Answer of the Relay to `GET .../response`. The last step repeats. */
  poll?: 'owner' | 'decline' | 'attacker' | 'garbage' | 'net_error' | 'silent';
  post?: NetStep;
  notify?: NetStep;
}

interface Observed {
  exit: 0 | 2;
  stdout: string[];
  stderr: string[];
  /** The decision log, raw. */
  log: string | undefined;
}

async function run(s: Scenario): Promise<Observed> {
  const clock = createVirtualClock(START, false);
  const scripted = createScriptedNetwork(clock);
  let challenge: Challenge | undefined;
  if (s.post !== undefined) scripted.script('https://relay.example/v1/challenges', s.post, 'POST');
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
  if (s.notify !== undefined) scripted.script('https://api.telegram.org/', s.notify, 'POST');
  scripted.script('https://api.telegram.org/', { status: 200, body: '{}' }, 'POST');

  const net: Network = {
    request: async (req) => {
      if (!(req.method === 'GET' && req.url.endsWith('/response'))) return scripted.request(req);
      if (challenge === undefined) throw new Error('no challenge posted');
      switch (s.poll ?? 'owner') {
        case 'owner':
        case 'attacker': {
          const key = s.poll === 'attacker' ? attacker : owner;
          const signed = await signChallenge({ ownerKey: key.signer, challenge });
          if (!signed.ok) throw new Error('sign failed');
          return { status: 200, body: JSON.stringify({ jws: signed.value.jws }), headers: {} };
        }
        case 'decline': {
          const declined = await signChallengeDecline({ ownerKey: owner.signer, challenge });
          if (!declined.ok) throw new Error('sign failed');
          return { status: 200, body: JSON.stringify({ jws: declined.value.jws }), headers: {} };
        }
        case 'garbage':
          return { status: 200, body: JSON.stringify({ jws: 'aaaa.bbbb.cccc' }), headers: {} };
        case 'net_error':
          // The connection drops right at the deadline: nobody answered.
          await clock.advance(300_000);
          throw new NetworkError('connect');
        case 'silent':
          await clock.advance(300_000);
          return { status: 204, body: '', headers: {} };
      }
    },
  };

  const fs = createMemoryFs();
  fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }), 0o600);
  const issued = await issueBinding(
    { ownerKey: owner.signer, agentDid: agent.did, expiresAt: START + 10 * 86_400_000 },
    { clock: () => START },
  );
  if (!issued.ok) throw new Error('issue failed');
  fs.seedFile(`${STORE}/${BINDING_FILE}`, JSON.stringify({ v: 1, credential: issued.value.credential }), 0o600);
  const proc = createFakeProcess({ env: ENV, argv: ['--assume-sensitive'] });
  const deps: GuardDeps = {
    clock,
    net,
    fs,
    stdin: createFakeStdin([CALL]),
    proc,
    random: (n) => new Uint8Array(n),
  };
  const exit = await runGuard(deps);
  return { exit, stdout: proc.stdoutText, stderr: proc.stderrText, log: fs.read(LOG) };
}

describe('ask flow baseline (askOwner outcomes through runGuard)', () => {
  // Recorded on the code as it was before the gatekeeper spec. Do not update these values to make a change pass.
  it('pins exit code, output and the raw decision log line of every outcome', async () => {
    const scenarios: Record<string, Scenario> = {
      approved: { poll: 'owner' },
      declined: { poll: 'decline' },
      wrong_key: { poll: 'attacker' },
      garbage_answer: { poll: 'garbage' },
      relay_down_at_deadline: { poll: 'net_error' },
      no_answer: { poll: 'silent' },
      post_rejected: { post: { status: 500, body: '' } },
      notify_rejected: { notify: { status: 500, body: '{}' } },
    };
    const observed: Record<string, Observed> = {};
    for (const [name, scenario] of Object.entries(scenarios)) observed[name] = await run(scenario);
    expect(observed).toMatchInlineSnapshot(`
      {
        "approved": {
          "exit": 0,
          "log": "{"at":1700000000000,"decision":"allow","tool":"sendMessage","challengeId":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","reason":"","fields":["text","to"]}
      ",
          "stderr": [
            "Approved in your Wallet. Go ahead.
      ",
          ],
          "stdout": [],
        },
        "declined": {
          "exit": 2,
          "log": "{"at":1700000000000,"decision":"deny","tool":"sendMessage","challengeId":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","reason":"Denied: your owner pressed Deny, so no ghost let this action through. Do not retry on your own; ask your owner first.","fields":["text","to"]}
      ",
          "stderr": [
            "Denied: your owner pressed Deny, so no ghost let this action through. Do not retry on your own; ask your owner first.
      ",
          ],
          "stdout": [],
        },
        "garbage_answer": {
          "exit": 2,
          "log": "{"at":1700000000000,"decision":"deny","tool":"sendMessage","challengeId":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","reason":"Denied: the signature does not match the owner key, so this looks like a mask. Do not retry on your own; ask your owner first.","fields":["text","to"]}
      ",
          "stderr": [
            "Denied: the signature does not match the owner key, so this looks like a mask. Do not retry on your own; ask your owner first.
      ",
          ],
          "stdout": [],
        },
        "no_answer": {
          "exit": 2,
          "log": "{"at":1700000288000,"decision":"deny","tool":"sendMessage","challengeId":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","reason":"Denied: the guard ran out of time. Do not retry on your own; ask your owner first.","fields":["text","to"]}
      ",
          "stderr": [
            "Denied: the guard ran out of time. Do not retry on your own; ask your owner first.
      ",
          ],
          "stdout": [],
        },
        "notify_rejected": {
          "exit": 2,
          "log": "{"at":1700000000000,"decision":"deny","tool":"sendMessage","challengeId":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","reason":"Denied: the owner could not be notified on Telegram. Do not retry on your own; ask your owner first.","fields":["text","to"]}
      ",
          "stderr": [
            "Denied: the owner could not be notified on Telegram. Do not retry on your own; ask your owner first.
      ",
          ],
          "stdout": [],
        },
        "post_rejected": {
          "exit": 2,
          "log": "{"at":1700000000000,"decision":"deny","tool":"sendMessage","challengeId":"","reason":"Denied: the relay rejected the approval request. Do not retry on your own; ask your owner first.","fields":["text","to"]}
      ",
          "stderr": [
            "Denied: the relay rejected the approval request. Do not retry on your own; ask your owner first.
      ",
          ],
          "stdout": [],
        },
        "relay_down_at_deadline": {
          "exit": 2,
          "log": "{"at":1700000288000,"decision":"deny","tool":"sendMessage","challengeId":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","reason":"Denied: the guard ran out of time. Do not retry on your own; ask your owner first.","fields":["text","to"]}
      ",
          "stderr": [
            "Denied: the guard ran out of time. Do not retry on your own; ask your owner first.
      ",
          ],
          "stdout": [],
        },
        "wrong_key": {
          "exit": 2,
          "log": "{"at":1700000000000,"decision":"deny","tool":"sendMessage","challengeId":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","reason":"Denied: the signature does not match the owner key, so this looks like a mask. Do not retry on your own; ask your owner first.","fields":["text","to"]}
      ",
          "stderr": [
            "Denied: the signature does not match the owner key, so this looks like a mask. Do not retry on your own; ask your owner first.
      ",
          ],
          "stdout": [],
        },
      }
    `);
  }, 30_000);

  it('the decision log of an outcome is exactly one line ending in a newline', async () => {
    for (const poll of ['owner', 'decline', 'attacker'] as const) {
      const out = await run({ poll });
      expect(out.log?.endsWith('\n')).toBe(true);
      expect(out.log?.split('\n').filter((l) => l !== '')).toHaveLength(1);
      expect(Object.keys(JSON.parse(out.log ?? '{}') as object)).toEqual(['at', 'decision', 'tool', 'challengeId', 'reason', 'fields']);
    }
  });
});
