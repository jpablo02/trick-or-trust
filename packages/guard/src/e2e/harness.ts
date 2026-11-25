// Test support only. Wires one in-process world for the e2e scenarios: the real Relay app, the real
// Seal, the real `runGuard` and `runAgentCli`, a Telegram double and a Wallet double. Nothing opens a
// socket. One virtual clock drives the Relay, the Guard and the network waits.
import { randomBytes } from 'node:crypto';
import { createApp } from '@trick-or-trust/relay';
import { issueBinding } from '@trick-or-trust/seal';
import {
  VAR_AGENT_STORE,
  VAR_BOT_TOKEN,
  VAR_CHAT_ID,
  VAR_DEV,
  VAR_LOG,
  VAR_RELAY_ORIGIN,
  VAR_WALLET_URL,
} from '../config/types.js';
import type { Dpapi, GuardDeps } from '../deps.js';
import { runGuard } from '../guard.js';
import { AGENT_KEY_FILE, BINDING_FILE } from '../keystore.js';
import { createVirtualClock, type VirtualClock } from '../testing/clock.js';
import { createMemoryFs, type MemoryFs } from '../testing/fs.js';
import { createFakeProcess, createFakeStdin, createFakeTty, type FakeProcess, type FakeTty } from '../testing/io.js';
import { agentKey, attackerKey, ownerKey, type TestKey } from '../testing/keys.js';
import { createLoopbackNetwork, type LocalService, type LoopbackNetwork } from './loopback-network.js';
import { createTelegramDouble, type TelegramDouble } from './telegram-double.js';
import { createWalletDouble, type WalletDouble } from './wallet-double.js';

export const E2E_START_MS = 1_700_000_000_000;
export const E2E_RELAY_ORIGIN = 'http://localhost:8787';
export const E2E_TELEGRAM_ORIGIN = 'http://127.0.0.1:8788';
export const E2E_WALLET_URL = 'https://wallet.example';
export const E2E_BOT_TOKEN = '123456:E2E-SECRET-TOKEN';
export const E2E_CHAT_ID = '4242';
export const E2E_STORE = '/store';
export const E2E_LOG = '/logs/guard.log';
export const E2E_SENSITIVE_CALL = JSON.stringify({ tool_name: 'sendMessage', tool_input: { text: 'hello' } });
const DAY_MS = 86_400_000;

export interface E2eKeys {
  readonly owner: TestKey;
  readonly attacker: TestKey;
  readonly agent: TestKey;
}

export interface E2eOptions {
  /** Seed the agent key and a valid Binding_Credential (default true). */
  readonly bound?: boolean;
  /** Platform of the in-memory file system (default posix). `win32` is needed to read a protected (v2) key. */
  readonly platform?: 'posix' | 'win32';
  /** DPAPI handed to the Guard, to read a protected (v2) key. */
  readonly dpapi?: Dpapi;
  /** Extra or overriding Guard environment variables. */
  readonly env?: Readonly<Record<string, string>>;
}

export interface GuardRun {
  readonly exitCode: 0 | 2;
  /** One entry per stderr write. */
  readonly stderr: readonly string[];
  /** Parsed lines of the decision log. */
  readonly log: readonly Record<string, unknown>[];
  /** Virtual milliseconds the run took. */
  readonly virtualMs: number;
  /** Real milliseconds the run took. */
  readonly realMs: number;
  readonly proc: FakeProcess;
}

export interface E2eHarness {
  readonly keys: E2eKeys;
  readonly clock: VirtualClock;
  readonly fs: MemoryFs;
  readonly net: LoopbackNetwork;
  /** The real Relay app (a Hono instance). */
  readonly relay: LocalService;
  readonly telegram: TelegramDouble;
  readonly wallet: WalletDouble;
  readonly env: Readonly<Record<string, string>>;
  /** Answer every approval message with `key` (the Owner, or an impostor). `undefined` stops answering. */
  respondWith(key: TestKey | undefined): void;
  /** Runs the Guard once with the given arguments and stdin text. */
  runGuard(options?: { argv?: readonly string[]; stdin?: string }): Promise<GuardRun>;
  /** Dependencies for `runAgentCli`, sharing the world's clock, Fs and loopback network. */
  agentCliDeps(tty?: FakeTty): {
    clock: VirtualClock;
    fs: MemoryFs;
    tty: FakeTty;
    proc: FakeProcess;
    net: LoopbackNetwork;
    random: (bytes: number) => Uint8Array;
  };
  /** Valid Binding_Credential for the agent, signed by `signer` (default the Owner). */
  bindingFor(signer?: TestKey, ttlMs?: number): Promise<string>;
}

export async function createE2eHarness(options: E2eOptions = {}): Promise<E2eHarness> {
  const keys: E2eKeys = { owner: await ownerKey(), attacker: await attackerKey(), agent: await agentKey() };
  const clock = createVirtualClock(E2E_START_MS, false);
  const fs = createMemoryFs(options.platform === undefined ? {} : { platform: options.platform });

  const relay = createApp({
    config: { port: 8787, allowedOrigins: [], rateLimitPerMinute: 100_000, maxChallenges: 1000, maxPolls: 1000 },
    clock: () => clock.now(),
    random: (bytes) => new Uint8Array(randomBytes(bytes)),
    clientAddress: () => '127.0.0.1',
  });

  let responder: TestKey | undefined;
  // Late-bound: the Telegram double needs the network and the network needs the double.
  const holder: { net?: LoopbackNetwork; wallet?: WalletDouble } = {};
  const telegram = createTelegramDouble((message) => {
    const net = holder.net;
    const wallet = holder.wallet;
    if (responder === undefined || net === undefined || wallet === undefined) return;
    const link = /\S+#\/approve\?\S+/.exec(message.text)?.[0];
    if (link !== undefined) net.track(wallet.approve(link, responder));
  });
  const net = createLoopbackNetwork({
    clock,
    services: { [E2E_RELAY_ORIGIN]: relay, [E2E_TELEGRAM_ORIGIN]: telegram },
    // The Guard's Telegram URL is fixed in code. Point it at the local double.
    rewrites: { 'https://api.telegram.org': E2E_TELEGRAM_ORIGIN },
  });
  const wallet = createWalletDouble({ net, clock });
  holder.net = net;
  holder.wallet = wallet;

  const env: Record<string, string> = {
    [VAR_RELAY_ORIGIN]: E2E_RELAY_ORIGIN,
    [VAR_WALLET_URL]: E2E_WALLET_URL,
    [VAR_BOT_TOKEN]: E2E_BOT_TOKEN,
    [VAR_CHAT_ID]: E2E_CHAT_ID,
    [VAR_AGENT_STORE]: E2E_STORE,
    [VAR_LOG]: E2E_LOG,
    [VAR_DEV]: '1',
    ...options.env,
  };

  const bindingFor = async (signer: TestKey = keys.owner, ttlMs = 10 * DAY_MS): Promise<string> => {
    const now = clock.now();
    const issued = await issueBinding(
      { ownerKey: signer.signer, agentDid: keys.agent.did, expiresAt: now + ttlMs },
      { clock: () => now },
    );
    if (!issued.ok) throw new Error(`issue failed: ${issued.reason}`);
    return issued.value.credential;
  };

  fs.seedFile(`${E2E_STORE}/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: keys.agent.privateJwk }), 0o600);
  if (options.bound !== false) {
    fs.seedFile(`${E2E_STORE}/${BINDING_FILE}`, JSON.stringify({ v: 1, credential: await bindingFor() }), 0o600);
  }

  return {
    keys,
    clock,
    fs,
    net,
    relay,
    telegram,
    wallet,
    env,
    respondWith(key) {
      responder = key;
    },
    async runGuard(run = {}) {
      const proc = createFakeProcess({ env, argv: run.argv ?? [] });
      const deps: GuardDeps = {
        clock,
        net,
        fs,
        stdin: createFakeStdin([run.stdin ?? E2E_SENSITIVE_CALL]),
        proc,
        random: (n) => new Uint8Array(randomBytes(n)),
        ...(options.dpapi !== undefined && { dpapi: options.dpapi }),
      };
      const startedVirtual = clock.now();
      const startedReal = performance.now();
      const exitCode = await runGuard(deps);
      const realMs = performance.now() - startedReal;
      const log = (fs.read(E2E_LOG) ?? '')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      return { exitCode, stderr: proc.stderrText, log, virtualMs: clock.now() - startedVirtual, realMs, proc };
    },
    agentCliDeps(tty = createFakeTty()) {
      return {
        clock,
        fs,
        tty,
        proc: createFakeProcess({ env }),
        net,
        random: (n) => new Uint8Array(randomBytes(n)),
      };
    },
    bindingFor,
  };
}
