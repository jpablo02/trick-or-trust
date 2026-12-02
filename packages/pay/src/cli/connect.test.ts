// Unit tests for `ttt-pay connect` (one-qr-connect task 9.5, Requirements 1.6, 1.7, 2.1, 2.10, 4.4, 4.5, 4.6, 5.1).
// Real Seal credentials, the memory file system, the virtual clock and a small fake Relay.
import { BINDING_FILE, NetworkError, type Network } from '@trick-or-trust/guard';
import { decodeConnectPayload, type ConnectPayload } from '@trick-or-trust/guard/wire';
import { ownerFingerprint } from '@trick-or-trust/seal';
import { generatePrivateKey } from 'viem/accounts';
import { beforeAll, describe, expect, it } from 'vitest';
import { addressOf, PAY_KEY_FILE, payKeyV1, printPayKeyFile } from '../pay-key.js';
import { createCommandWorld } from '../testing/cli-world.js';
import { NOW, paymentLimits } from '../testing/arbitraries.js';
import { bindingFor, makeKey, mandateFor, type TestKey } from '../testing/credentials.js';
import { CONNECT_MESSAGES, connectCommand, parseConnectArgs, runConnect, type ConnectDeps, type ConnectOptions } from './connect.js';
import { COMMANDS, runCli, USAGE } from './dispatch.js';

const STORE = '/store';
const RELAY = 'https://relay.example';
const SHOP = 'https://shop.example';
const GUARD_VERIFY_TIMEOUT_MS = 5000;
const BINDING_PATH = `${STORE}/${BINDING_FILE}`;
const offerId = (n: number): string => String(n).padStart(43, 'A');

let agent: TestKey;
let owner: TestKey;
let stranger: TestKey;
let payKeyText: string;
let payer: string;
let bindingCredential: string;
let mandateCredential: string;
let agentFp: string;
let ownerFp: string;
let strangerFp: string;

async function fingerprintOf(did: string): Promise<string> {
  const fp = await ownerFingerprint(did);
  if (!fp.ok) throw new Error('fingerprint');
  return fp.value;
}

beforeAll(async () => {
  [agent, owner, stranger] = await Promise.all([makeKey(), makeKey(), makeKey()]);
  const key = generatePrivateKey();
  payer = addressOf(key);
  payKeyText = printPayKeyFile(payKeyV1(key));
  bindingCredential = (await bindingFor(owner, agent.did, NOW)).credential;
  mandateCredential = (await mandateFor(owner, agent.did, paymentLimits({ payerAddress: payer, counterparty: SHOP }), NOW)).credential;
  [agentFp, ownerFp, strangerFp] = await Promise.all([fingerprintOf(agent.did), fingerprintOf(owner.did), fingerprintOf(stranger.did)]);
});

type Tty = ConnectDeps['tty'];
const noTty: Tty = { isInteractive: () => false, readLine: async () => undefined };

interface RunOptions {
  readonly env?: Record<string, string>;
  readonly tty?: Tty;
  readonly renderQr?: ConnectDeps['renderQr'];
  readonly binding?: string | undefined;
  readonly mandate?: string | undefined;
  readonly options?: ConnectOptions;
}

/** Runs the command against a Relay that hands out the given credentials on the first poll (or never, when undefined). */
async function run(o: RunOptions = {}) {
  const posts: { agentDid: string; pairingCode: string }[] = [];
  const net: Network = {
    async request(req) {
      if (!req.url.startsWith(RELAY)) throw new NetworkError('connect');
      if (req.method === 'POST') {
        posts.push(JSON.parse(req.body ?? '{}') as { agentDid: string; pairingCode: string });
        return { status: 201, body: JSON.stringify({ id: offerId(posts.length - 1) }), headers: {} };
      }
      const credential = req.url.includes(offerId(0)) ? o.binding : o.mandate;
      if (credential === undefined) return { status: 204, body: '', headers: {} };
      return { status: 200, body: JSON.stringify({ credential }), headers: {} };
    },
  };
  const env = { TTT_AGENT_STORE: STORE, TTT_RELAY_ORIGIN: RELAY, TTT_SHOP_ORIGIN: SHOP, ...(o.env ?? {}) };
  const world = createCommandWorld({ env, net });
  world.fs.seed(`${STORE}/agent-key.json`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }));
  world.fs.seed(`${STORE}/${PAY_KEY_FILE}`, payKeyText);
  // The Guard's `loadBinding` races real crypto against a 5 s timeout, so that one virtual sleep must never end by itself.
  const clock: ConnectDeps['clock'] = {
    now: world.clock.now,
    sleep: (ms, signal) =>
      ms === GUARD_VERIFY_TIMEOUT_MS
        ? new Promise<void>((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
        : world.clock.sleep(ms, signal),
  };
  const deps: ConnectDeps = { ...world.deps, clock, tty: o.tty ?? noTty, ...(o.renderQr !== undefined ? { renderQr: o.renderQr } : {}) };
  const code = await runConnect(deps, o.options ?? {});
  return { code, world, posts, stdout: world.collected.stdout.join(''), stderr: world.collected.stderr.join('') };
}

function payloadOf(stdout: string): ConnectPayload {
  const line = stdout.split('\n').find((l) => l.startsWith('trickortrust://connect?'));
  expect(line, 'the Connect_Payload line').toBeDefined();
  const decoded = decodeConnectPayload(line);
  expect(decoded.ok).toBe(true);
  return (decoded as { ok: true; value: ConnectPayload }).value;
}

/** A terminal that answers once and records every prompt it was given. */
function answering(text: string | undefined): { tty: Tty; prompts: string[] } {
  const prompts: string[] = [];
  return {
    prompts,
    tty: {
      isInteractive: () => true,
      readLine: async (prompt) => {
        prompts.push(prompt);
        return text;
      },
    },
  };
}

describe('ttt-pay connect: smoke', () => {
  it('exits 2 for --days outside 7, 30, 90 and makes no network call', async () => {
    let calls = 0;
    const world = createCommandWorld({
      net: {
        request: async () => {
          calls++;
          throw new Error('no network expected');
        },
      },
    });
    const code = await runConnect({ ...world.deps, tty: noTty }, { days: '45' });
    expect(code).toBe(2);
    expect(calls).toBe(0);
    expect(world.collected.stderr.join('')).toContain('usage: ttt-pay connect');
  });

  it('parses flags in both forms and rejects unknown or repeated flags', () => {
    expect(parseConnectArgs(['--days=30', '--max-per-day', '0.5'])).toEqual({ ok: true, options: { days: '30', maxPerDayUsdc: '0.5' } });
    expect(parseConnectArgs(['--nope', 'x']).ok).toBe(false);
    expect(parseConnectArgs(['--days', '7', '--days', '30']).ok).toBe(false);
  });
});

describe('defaults and the shown proposal (Requirements 2.1, 2.10)', () => {
  it('proposes TTT_SHOP_ORIGIN, 0.02 USDC per payment, 0.10 USDC per day and 90 days, and asks no question about limits', async () => {
    const { tty, prompts } = answering('y');
    const r = await run({ binding: bindingCredential, mandate: mandateCredential, tty });
    expect(r.code).toBe(0);
    const payload = payloadOf(r.stdout);
    expect(payload.counterparty).toBe(SHOP);
    expect(payload.maxPerPayment).toBe('20000');
    expect(payload.maxPerDay).toBe('100000');
    expect(payload.days).toBe('90');
    expect(payload.payer).toBe(payer);
    expect(payload.did).toBe(agent.did);
    // The only prompt is the Owner confirmation.
    expect(prompts).toEqual([CONNECT_MESSAGES.confirmPrompt]);
  });

  it('asks nothing at all when --owner pins the Owner', async () => {
    const { tty, prompts } = answering('y');
    const r = await run({ binding: bindingCredential, mandate: mandateCredential, tty, options: { owner: owner.did } });
    expect(r.code).toBe(0);
    expect(prompts).toEqual([]);
  });
});

describe('an invalid TTT_SHOP_ORIGIN (Requirements 2.13, 2.14)', () => {
  it('without --counterparty exits 1 before any network call, naming TTT_SHOP_ORIGIN and the example origin', async () => {
    const r = await run({ env: { TTT_SHOP_ORIGIN: 'not a url' } });
    expect(r.code).toBe(1);
    expect(r.posts).toEqual([]);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('TTT_SHOP_ORIGIN');
    expect(r.stderr).toContain('https://shop.example');
    expect(r.stderr).not.toContain('localhost');
    expect(r.stderr).toContain(CONNECT_MESSAGES.shopOriginInvalid);
  });

  it('is irrelevant when --counterparty is given: connect proposes the flag value', async () => {
    const r = await run({
      env: { TTT_SHOP_ORIGIN: 'not a url' },
      binding: bindingCredential,
      mandate: mandateCredential,
      options: { counterparty: 'https://flag.example', owner: owner.did },
    });
    expect(r.code).toBe(0);
    expect(payloadOf(r.stdout).counterparty).toBe('https://flag.example');
  });

  it('still exits 2 for a malformed --counterparty', async () => {
    const r = await run({ env: { TTT_SHOP_ORIGIN: 'not a url' }, options: { counterparty: 'ftp://x.example' } });
    expect(r.code).toBe(2);
    expect(r.posts).toEqual([]);
  });
});

describe('QR code and fingerprints (Requirements 1.6, 1.7)', () => {
  it('shows the QR, the same text on one line, the agent fingerprint and the Owner fingerprint', async () => {
    let drawn: string | undefined;
    const r = await run({
      binding: bindingCredential,
      mandate: mandateCredential,
      tty: answering('y').tty,
      renderQr: async (text) => {
        drawn = text;
        return '##QR-ART##';
      },
    });
    expect(r.code).toBe(0);
    const payload = payloadOf(r.stdout);
    expect(payload.did).toBe(agent.did);
    expect(drawn).toBeDefined();
    expect(r.stdout).toContain(`${drawn}\n`);
    expect(r.stdout).toContain('##QR-ART##');
    expect(r.stdout).toContain(CONNECT_MESSAGES.agentFingerprint(agentFp));
    expect(r.stdout).toContain(CONNECT_MESSAGES.ownerFingerprint(ownerFp));
  });

  it('still prints the payload line when the QR renderer throws, and carries on to the pairing', async () => {
    const r = await run({
      binding: bindingCredential,
      mandate: mandateCredential,
      options: { owner: owner.did },
      renderQr: async () => {
        throw new Error('no qrcode module');
      },
    });
    expect(r.code).toBe(0);
    expect(payloadOf(r.stdout).did).toBe(agent.did);
    expect(r.stdout).toContain(CONNECT_MESSAGES.agentFingerprint(agentFp));
    expect(r.stdout).toContain(CONNECT_MESSAGES.connected);
    expect(r.stdout).toContain('Connected! Now tap All set in your Wallet.');
  });

  it('still prints the payload line when no renderer exists or it returns nothing', async () => {
    for (const renderQr of [undefined, async () => undefined]) {
      const r = await run({ binding: bindingCredential, mandate: mandateCredential, options: { owner: owner.did }, renderQr });
      expect(r.code).toBe(0);
      expect(payloadOf(r.stdout).did).toBe(agent.did);
    }
  });
});

describe('Owner confirmation (Requirements 4.5, 4.6)', () => {
  it('stores the binding when the Owner types y', async () => {
    const r = await run({ binding: bindingCredential, mandate: mandateCredential, tty: answering(' y\n').tty });
    expect(r.code).toBe(0);
    expect(r.world.fs.text(BINDING_PATH)).toBeDefined();
  });

  it('treats any other answer as not confirmed: exit 1 and nothing stored', async () => {
    for (const answer of ['n', 'yes', '', 'Y!', 'no']) {
      const r = await run({ binding: bindingCredential, mandate: mandateCredential, tty: answering(answer).tty });
      expect(r.code, `answer ${JSON.stringify(answer)}`).toBe(1);
      expect(r.stderr).toContain(CONNECT_MESSAGES.notConfirmed);
      expect(r.world.fs.text(BINDING_PATH)).toBeUndefined();
    }
  });

  it('treats end of input as not confirmed', async () => {
    const r = await run({ binding: bindingCredential, mandate: mandateCredential, tty: answering(undefined).tty });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(CONNECT_MESSAGES.notConfirmed);
    expect(r.world.fs.text(BINDING_PATH)).toBeUndefined();
  });

  it('treats 60 seconds without an answer as not confirmed', async () => {
    let aborted = false;
    const tty: Tty = {
      isInteractive: () => true,
      readLine: (_prompt, signal) =>
        new Promise((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              aborted = true;
              resolve(undefined);
            },
            { once: true },
          );
        }),
    };
    const r = await run({ binding: bindingCredential, mandate: mandateCredential, tty });
    expect(aborted).toBe(true);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(CONNECT_MESSAGES.notConfirmed);
    expect(r.world.fs.text(BINDING_PATH)).toBeUndefined();
  });

  it('without --owner and without a terminal asks for --owner and exits 1, storing nothing', async () => {
    const r = await run({ binding: bindingCredential, mandate: mandateCredential, tty: noTty });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(CONNECT_MESSAGES.needOwnerFlag);
    expect(r.stderr).toContain('--owner');
    expect(r.world.fs.text(BINDING_PATH)).toBeUndefined();
  });
});

describe('--owner mismatch (Requirement 4.4)', () => {
  it('prints the pinned and the received fingerprints to the error output, exits 1 and stores nothing', async () => {
    const r = await run({ binding: bindingCredential, mandate: mandateCredential, options: { owner: stranger.did } });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(CONNECT_MESSAGES.ownerMismatch);
    expect(r.stderr).toContain(CONNECT_MESSAGES.pinnedFingerprint(strangerFp));
    expect(r.stderr).toContain(CONNECT_MESSAGES.receivedFingerprint(ownerFp));
    expect(r.world.fs.text(BINDING_PATH)).toBeUndefined();
    expect(r.stdout).not.toContain(CONNECT_MESSAGES.connected);
  });
});

describe('retry message after a mandate failure (Requirement 5.1)', () => {
  it('says the agent is connected, the limits were not received and `ttt-pay mandate receive` retries; keeps binding.json', async () => {
    const r = await run({ binding: bindingCredential, mandate: undefined, options: { owner: owner.did } });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(CONNECT_MESSAGES.limitsMissing);
    expect(CONNECT_MESSAGES.limitsMissing).toBe(
      'The agent is connected, but the limits were not received. Run "ttt-pay mandate receive" to get them. The binding was kept.',
    );
    expect(r.stderr).toContain('ttt-pay mandate receive');
    expect(r.world.fs.text(BINDING_PATH)).toBeDefined();
  });
});

describe('dispatch and usage wording (Requirement 2.7)', () => {
  it('wires `connect` in the dispatch table and lists it in the usage', () => {
    expect(COMMANDS.connect).toBe(connectCommand);
    expect(USAGE).toContain('ttt-pay connect [--counterparty <origin>]');
  });

  it('`ttt-pay connect` through runCli reaches connectCommand: a malformed flag prints the exact connect usage and returns 2', async () => {
    const out: string[] = [];
    const io = { stdout: (t: string) => void out.push(t), stderr: (t: string) => void out.push(t) };
    expect(await runCli(['connect', '--nope', 'x'], io)).toBe(2);
    expect(out).toEqual([
      'usage: ttt-pay connect [--counterparty <origin>] [--max-per-payment <usdc>] [--max-per-day <usdc>] [--days 7|30|90] [--relay <origin>] [--owner <did:jwk>]\n',
    ]);
    expect(out).not.toEqual([USAGE]);
  });

  it('runConnect prints the same exact usage for a malformed value and exits 2', async () => {
    const r = await run({ options: { maxPerDayUsdc: 'abc' } });
    expect(r.code).toBe(2);
    expect(r.posts).toEqual([]);
    expect(r.stderr).toBe(CONNECT_MESSAGES.usage);
  });
});
