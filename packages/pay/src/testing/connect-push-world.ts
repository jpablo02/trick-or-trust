// Test support only: runs `ttt-pay connect` against a fake Relay that serves three offers
// (binding, mandate, push), with real Seal credentials and the memory file system.
import { NetworkError, type Network, type VapidKeys } from '@trick-or-trust/guard';
import { decodeConnectPayload, encryptPushBox, type ConnectPayload } from '@trick-or-trust/guard/wire';
import { generatePrivateKey } from 'viem/accounts';
import { runConnect, type ConnectDeps } from '../cli/connect.js';
import { addressOf, PAY_KEY_FILE, payKeyV1, printPayKeyFile } from '../pay-key.js';
import { NOW, paymentLimits } from './arbitraries.js';
import { createCommandWorld } from './cli-world.js';
import { bindingFor, makeKey, mandateFor, type TestKey } from './credentials.js';

export const PUSH_STORE = '/store';
export const PUSH_RELAY = 'https://relay.example';
export const PUSH_SHOP = 'https://shop.example';
const GUARD_VERIFY_TIMEOUT_MS = 5000;
export const pushOfferId = (n: number): string => String(n).padStart(43, 'A');

export interface PushCredentials {
  readonly agent: TestKey;
  readonly owner: TestKey;
  readonly payKeyText: string;
  readonly binding: string;
  readonly mandate: string;
}

export async function makePushCredentials(): Promise<PushCredentials> {
  const [agent, owner] = await Promise.all([makeKey(), makeKey()]);
  const key = generatePrivateKey();
  const payer = addressOf(key);
  return {
    agent,
    owner,
    payKeyText: printPayKeyFile(payKeyV1(key)),
    binding: (await bindingFor(owner, agent.did, NOW)).credential,
    mandate: (await mandateFor(owner, agent.did, paymentLimits({ payerAddress: payer, counterparty: PUSH_SHOP }), NOW)).credential,
  };
}

/** What the fake Relay answers when the agent polls the push offer. */
export type PushOfferBehaviour =
  | { readonly kind: 'refuse' }
  | { readonly kind: 'never' }
  | { readonly kind: 'box'; readonly plaintext: string }
  | { readonly kind: 'raw'; readonly credential: string }
  | { readonly kind: 'wrong-secret'; readonly plaintext: string };

export interface PushRunOptions {
  readonly push: PushOfferBehaviour;
  readonly vapid?: VapidKeys;
  /** Files to seed in the store before the run: path relative to the store dir. */
  readonly seed?: Readonly<Record<string, string>>;
}

export async function runPushConnect(creds: PushCredentials, o: PushRunOptions) {
  const posts: { agentDid: string; pairingCode: string }[] = [];
  const polls: { id: string; code: string | undefined }[] = [];
  let payload: ConnectPayload | undefined;
  const stdoutRef: { read: () => string } = { read: () => '' };
  const payloadFromOutput = (): ConnectPayload | undefined => {
    if (payload !== undefined) return payload;
    const line = stdoutRef.read().split('\n').find((l) => l.startsWith('trickortrust://connect?'));
    const decoded = decodeConnectPayload(line);
    if (decoded.ok) payload = decoded.value;
    return payload;
  };

  const net: Network = {
    async request(req) {
      if (!req.url.startsWith(PUSH_RELAY)) throw new NetworkError('connect');
      if (req.method === 'POST') {
        posts.push(JSON.parse(req.body ?? '{}') as { agentDid: string; pairingCode: string });
        if (posts.length === 3 && o.push.kind === 'refuse') return { status: 500, body: '', headers: {} };
        return { status: 201, body: JSON.stringify({ id: pushOfferId(posts.length - 1) }), headers: {} };
      }
      const id = req.url.split('/')[5] ?? '';
      polls.push({ id, code: req.headers?.['x-pairing-code'] });
      const reply = (credential: string) => ({ status: 200, body: JSON.stringify({ credential }), headers: {} });
      if (id === pushOfferId(0)) return reply(creds.binding);
      if (id === pushOfferId(1)) return reply(creds.mandate);
      const p = payloadFromOutput();
      const behaviour = o.push;
      if (p === undefined || p.pushId === undefined || p.pushSecret === undefined) return { status: 404, body: '', headers: {} };
      if (behaviour.kind === 'box') return reply(await encryptPushBox(Buffer.from(p.pushSecret, 'base64url'), p.pushId, behaviour.plaintext));
      if (behaviour.kind === 'wrong-secret') return reply(await encryptPushBox(new Uint8Array(32).fill(7), p.pushId, behaviour.plaintext));
      if (behaviour.kind === 'raw') return reply(behaviour.credential);
      return { status: 204, body: '', headers: {} };
    },
  };

  const env = { TTT_AGENT_STORE: PUSH_STORE, TTT_RELAY_ORIGIN: PUSH_RELAY, TTT_SHOP_ORIGIN: PUSH_SHOP };
  const world = createCommandWorld({ env, net });
  stdoutRef.read = () => world.collected.stdout.join('');
  world.fs.seed(`${PUSH_STORE}/agent-key.json`, JSON.stringify({ v: 1, privateJwk: creds.agent.privateJwk }));
  world.fs.seed(`${PUSH_STORE}/${PAY_KEY_FILE}`, creds.payKeyText);
  for (const [name, text] of Object.entries(o.seed ?? {})) world.fs.seed(`${PUSH_STORE}/${name}`, text);
  // The Guard's `loadBinding` races real crypto against a 5 s timeout, so that one virtual sleep must never end by itself.
  const clock: ConnectDeps['clock'] = {
    now: world.clock.now,
    sleep: (ms, signal) =>
      ms === GUARD_VERIFY_TIMEOUT_MS
        ? new Promise<void>((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
        : world.clock.sleep(ms, signal),
  };
  const deps: ConnectDeps = {
    ...world.deps,
    clock,
    tty: { isInteractive: () => false, readLine: async () => undefined },
    ...(o.vapid !== undefined ? { generateVapid: () => o.vapid as VapidKeys } : {}),
  };
  const code = await runConnect(deps, { owner: creds.owner.did });
  return {
    code,
    world,
    posts,
    polls,
    payload: payloadFromOutput(),
    stdout: world.collected.stdout.join(''),
    stderr: world.collected.stderr.join(''),
  };
}
