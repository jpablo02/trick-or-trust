// The world of the end-to-end test: the REAL Library and Gatekeeper (`apps/gatekeeper`), the REAL Registry routes
// (`apps/registry`) and the REAL pay tool (`packages/pay`, with the Guard's `askOwner`, the x402 client and the Seal),
// connected in one process. Only the edges are fake: the facilitator (a spy that settles nothing), the clock, the
// Relay and Telegram, and the agent's file system. The Library and the Registry keep their state on disk in a
// temporary directory so a restart can be tested.
//
// Testnet constants only. Every key is generated at run time and never printed, logged or written to a fixture.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGatekeeper, loadConfigOrThrow } from '@trick-or-trust/gatekeeper';
import type { Adapters, Gatekeeper } from '@trick-or-trust/gatekeeper';
import { NetworkError } from '@trick-or-trust/guard';
import type { Clock, Network, Process } from '@trick-or-trust/guard';
import {
  createPayTool,
  loadPayConfig,
  PERSON_FILE,
  serializePersonStore,
  serializeMandateStore,
  MANDATES_FILE,
} from '@trick-or-trust/pay';
import type { PayDeps, PayTool } from '@trick-or-trust/pay';
import {
  createRateLimiter,
  createApp as createRegistryApp,
  InMemoryStore,
  loadConfig as loadRegistryConfig,
  MAX_TRACKED_CLIENTS,
  openRevocationStore,
  RATE_WINDOW_MS,
} from '@trick-or-trust/registry';
import {
  createPersonPresentation,
  issueBinding,
  issueMandate,
  issuePersonCredential,
  jwkToDid,
  PAYMENT_ACTION,
  PAYMENT_ASSET,
  PAYMENT_NETWORK,
  signChallenge,
  signChallengeDecline,
  signRevocationList,
} from '@trick-or-trust/seal';
import type { Challenge, Did, PaymentMandateLimits, PrivateJwk, PublicJwk } from '@trick-or-trust/seal';
import { decodePaymentSignatureHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import type { FacilitatorClient } from '@x402/core/server';
import { x402ResourceServer } from '@x402/core/server';
import type { ClientEvmSigner } from '@x402/evm';
import { ExactEvmScheme } from '@x402/evm/exact/server';
import { paymentMiddleware } from '@x402/hono';
import { Hono } from 'hono';
import { createMemoryFs } from './memory-fs.js';
import type { MemoryFs } from './memory-fs.js';

// ---- constants (testnet only, example hosts) ----

export const NOW = 1_800_000_000_000;
export const DAY_MS = 86_400_000;
export const LIBRARY = 'https://library.example';
export const REGISTRY = 'https://registry.example';
export const PLAIN = 'https://plain-shop.example';
export const RELAY = 'https://relay.example';
export const PAY_TO = '0x1111111111111111111111111111111111111111';
export const PAYER = '0x2222222222222222222222222222222222222222';
export const OTHER_PAYER = '0x3333333333333333333333333333333333333333';
export const STORE = '/store';
export const LOG = '/logs/guard.log';
export const PAGE_PATH = '/library/lab-notes/alpha';
export const OTHER_PAGE_PATH = '/library/lab-notes/beta';
export const NOTEBOOK_PATH = '/library/lab-notes';
export const PAGE_PRICE = 10_000;
export const NOTEBOOK_PRICE = 30_000;
/** The demo mandate of the Lab Library (gatekeeper spec, Requirement 22.15). */
export const DEMO_LIMITS = { maxAmountPerPayment: 20_000, maxAmountPerDay: 100_000 } as const;
const FIXTURE_CONTENT = fileURLToPath(new URL('../fixtures/content', import.meta.url));
const SETTLEMENT_TX = `0x${'ab'.repeat(32)}`;

// ---- keys and credentials ----

export interface TestKey {
  readonly privateJwk: PrivateJwk;
  readonly publicJwk: PublicJwk;
  readonly did: Did;
}

export async function makeKey(): Promise<TestKey> {
  const pair = await globalThis.crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = await globalThis.crypto.subtle.exportKey('jwk', pair.privateKey);
  if (jwk.x === undefined || jwk.y === undefined || jwk.d === undefined) throw new Error('key export failed');
  const publicJwk: PublicJwk = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
  const did = jwkToDid(publicJwk);
  if (!did.ok) throw new Error('did derivation failed');
  return { privateJwk: { ...publicJwk, d: jwk.d }, publicJwk, did: did.value };
}

// ---- clock ----

export interface FakeClock extends Clock {
  advance(ms: number): void;
}

/** Time moves only with `advance`. `sleep` waits for it, so the pay tool's deadline timer never fires on its own. */
export function createFakeClock(start = NOW): FakeClock {
  let current = start;
  const timers: { due: number; resolve: () => void }[] = [];
  return {
    now: () => current,
    advance(ms) {
      current += ms;
      for (const timer of timers.splice(0)) {
        if (timer.due <= current) timer.resolve();
        else timers.push(timer);
      }
    },
    sleep(ms, signal) {
      return new Promise<void>((resolve, reject) => {
        const timer = { due: current + Math.max(0, ms), resolve };
        timers.push(timer);
        signal?.addEventListener(
          'abort',
          () => {
            const i = timers.indexOf(timer);
            if (i >= 0) timers.splice(i, 1);
            reject(new Error('aborted'));
          },
          { once: true },
        );
      });
    },
  };
}

// ---- facilitator spy ----

export interface FacilitatorSpy extends FacilitatorClient {
  readonly calls: { verify: number; settle: number };
}

/** Accepts every payment it is asked about and counts the calls. It never touches a network. */
export function createFacilitatorSpy(): FacilitatorSpy {
  const calls = { verify: 0, settle: 0 };
  const payerOf = (payload: unknown): string => {
    const from = (payload as { payload?: { authorization?: { from?: unknown } } }).payload?.authorization?.from;
    return typeof from === 'string' ? from : PAYER;
  };
  return {
    calls,
    getSupported: () =>
      Promise.resolve({ kinds: [{ x402Version: 2, scheme: 'exact', network: PAYMENT_NETWORK }], extensions: [], signers: {} }),
    verify(payload) {
      calls.verify += 1;
      return Promise.resolve({ isValid: true, payer: payerOf(payload) });
    },
    settle(payload) {
      calls.settle += 1;
      return Promise.resolve({ success: true, transaction: SETTLEMENT_TX, network: PAYMENT_NETWORK, payer: payerOf(payload) });
    },
  } as FacilitatorSpy;
}

// ---- the Registry ----

export interface RegistryHost {
  /** The current app. Replaced by `restart`. */
  fetch(request: Request): Promise<Response>;
  /** A new app over the same data directory: the process restarted. */
  restart(): Promise<void>;
}

export async function createRegistryHost(dataDir: string, registryKey: TestKey, clock: Clock): Promise<RegistryHost> {
  const loaded = loadRegistryConfig({
    REGISTRY_KEY: JSON.stringify(registryKey.privateJwk),
    GITHUB_CLIENT_ID: 'unused-in-this-test',
    GITHUB_CLIENT_SECRET: 'unused-in-this-test',
    PUBLIC_BASE_URL: REGISTRY,
    REGISTRY_DATA_DIR: dataDir,
  });
  if (!loaded.ok) throw new Error(`registry configuration invalid: ${loaded.error.variable}`);
  const config = loaded.value;
  const now = (): number => clock.now();
  const build = async (): Promise<Hono> =>
    createRegistryApp(
      {
        revocations: await openRevocationStore(dataDir),
        config,
        clock: now,
        random: (bytes) => globalThis.crypto.getRandomValues(new Uint8Array(bytes)),
        store: new InMemoryStore(now, { maxEntries: config.storeMaxEntries, maxNonces: config.nonceMaxEntries }),
        github: {
          authorizeUrl: () => {
            throw new Error('GitHub is not part of this test');
          },
          fetchProfile: () => Promise.reject(new Error('GitHub is not part of this test')),
        },
        rateLimiter: createRateLimiter(now, { limit: 1_000_000, windowMs: RATE_WINDOW_MS, maxClients: MAX_TRACKED_CLIENTS }),
        clientAddress: () => '203.0.113.7',
      },
      { log: () => undefined },
    );
  let app = await build();
  return {
    fetch: async (request) => app.fetch(request),
    restart: async () => {
      app = await build();
    },
  };
}

/** The Wallet's part, played with the Seal: sign the owner's list and PUT it to the Registry. Returns the HTTP status. */
export async function publishRevocations(
  registry: Pick<RegistryHost, 'fetch'>,
  owner: TestKey,
  ids: readonly string[],
  version: number,
  clock: Clock,
): Promise<{ status: number; jws: string }> {
  const signed = await signRevocationList({ ownerKey: owner.privateJwk, ownerDid: owner.did, ids: [...ids], version }, { clock: () => clock.now() });
  if (!signed.ok) throw new Error(`list not signed: ${signed.reason}`);
  const res = await registry.fetch(
    new Request(`${REGISTRY}/v1/revocations`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jws: signed.value.jws }),
    }),
  );
  return { status: res.status, jws: signed.value.jws };
}

// ---- the Library ----

export function startLibrary(input: {
  readonly dataDir: string;
  readonly clock: Clock;
  readonly registry: Pick<RegistryHost, 'fetch'>;
  readonly registryDid: string;
  /** Omit it to use the public testnet facilitator (the live tests do). */
  readonly facilitator?: FacilitatorClient;
  /** Public receiving address. Default: a fake one. The live tests give a real testnet address. */
  readonly payTo?: string;
}): Gatekeeper {
  const config = loadConfigOrThrow({
    GATEKEEPER_PUBLIC_ORIGIN: LIBRARY,
    GATEKEEPER_PAY_TO: input.payTo ?? PAY_TO,
    GATEKEEPER_REGISTRY_DID: input.registryDid,
    GATEKEEPER_REVOCATIONS_URL: `${REGISTRY}/v1/revocations`,
    GATEKEEPER_DATA_DIR: input.dataDir,
  });
  const adapters: Adapters = {
    clock: () => input.clock.now(),
    randomBytes: (size) => globalThis.crypto.getRandomValues(new Uint8Array(size)),
    fetch: ((target: string | URL | Request, init?: RequestInit) =>
      input.registry.fetch(new Request(target, init))) as typeof fetch,
    contentDir: FIXTURE_CONTENT,
  };
  return buildGatekeeper(config, adapters, input.facilitator === undefined ? {} : { facilitator: input.facilitator });
}

/** A plain x402 shop with no Gatekeeper: its 402 carries no `TTT-Challenge`. */
export function createPlainShop(facilitator: FacilitatorClient): Hono {
  const server = new x402ResourceServer(facilitator).register(PAYMENT_NETWORK, new ExactEvmScheme());
  const app = new Hono();
  app.use(
    paymentMiddleware(
      {
        'GET /paid': {
          accepts: {
            scheme: 'exact',
            network: PAYMENT_NETWORK,
            payTo: PAY_TO,
            price: { asset: PAYMENT_ASSET, amount: String(PAGE_PRICE), extra: { name: 'USDC', version: '2' } },
            maxTimeoutSeconds: 60,
          },
          resource: `${PLAIN}/paid`,
          description: 'A plain x402 shop',
          mimeType: 'text/plain',
        },
      },
      server,
    ),
  );
  app.get('/paid', (c) => c.text('PLAIN-SHOP-CONTENT'));
  return app;
}

// ---- the agent's side ----

export type OwnerAnswer = 'approve' | 'decline';

/** What the shop sees of each request the agent sends. */
export interface SeenRequest {
  readonly url: string;
  readonly paid: boolean;
  readonly headers: Headers;
  readonly status: number;
  readonly responseHeaders: Headers;
}

export interface Hosts {
  library?: Gatekeeper;
  plain?: Hono;
  registry: RegistryHost;
}

export interface AgentOptions {
  readonly keys: Keys;
  readonly clock: FakeClock;
  readonly hosts: Hosts;
  /** One mandate per entry, for the shop `counterparty`. Default: the demo mandate for the Library. */
  readonly mandates?: readonly { readonly counterparty: string; readonly maxAmountPerPayment?: number; readonly maxAmountPerDay?: number }[];
  /** Mandate credentials already issued (another agent store holding the same mandate). Replaces `mandates`. */
  readonly mandateCredentials?: readonly { readonly id: string; readonly credential: string }[];
  /** Refresh the owner's list from the Registry before a payment (`TTT_REVOCATIONS_URL`). Default true. */
  readonly online?: boolean;
  /** A signed list to start with in the agent's cache (`revocation-cache.json`). */
  readonly cachedList?: string;
  readonly person?: boolean;
  readonly answer?: OwnerAnswer;
  readonly signerAddress?: string;
  /** The real signer of the live tests. Default: a fake that signs nothing real. */
  readonly signer?: ClientEvmSigner;
  /** The `payerAddress` written into the mandates. Default: the fake `PAYER`. */
  readonly mandatePayer?: string;
  /** Epoch ms used to issue the credentials and to open their windows. Default: the fake `NOW`. */
  readonly issuedAt?: number;
  /** Rewrites the request just before it reaches the shop. Used to play a dishonest agent. */
  readonly tamper?: (request: Request) => Request | Promise<Request>;
}

export interface Keys {
  readonly owner: TestKey;
  readonly agent: TestKey;
  readonly registry: TestKey;
}

export interface Agent {
  readonly tool: PayTool;
  readonly fs: MemoryFs;
  readonly mandateIds: readonly string[];
  /** The stored mandates, to give the same mandate to a second agent store. */
  readonly mandateCredentials: readonly { readonly id: string; readonly credential: string }[];
  readonly seen: SeenRequest[];
  /** Challenges the Relay accepted for the Owner, in order. */
  readonly challenges: Challenge[];
  readonly signerCalls: () => number;
  /** URLs of every request the agent sent to the Registry. */
  readonly registryCalls: string[];
  setAnswer(answer: OwnerAnswer): void;
}

const challengeId = (n: number): string => String(n).padStart(43, 'A');

function fakeProcess(env: Readonly<Record<string, string>>): Process {
  return {
    env: (name) => env[name],
    argv: () => [],
    onFatal: () => undefined,
    exit: (): never => {
      throw new Error('exit');
    },
    stderr: () => undefined,
    stdout: () => undefined,
  };
}

export async function createAgent(options: AgentOptions): Promise<Agent> {
  const { keys, clock, hosts } = options;
  const fs = createMemoryFs(() => clock.now());
  const at = options.issuedAt ?? NOW;

  // Binding, mandates and (optionally) the person presentation, issued with the Seal.
  fs.seed(`${STORE}/agent-key.json`, JSON.stringify({ v: 1, privateJwk: keys.agent.privateJwk }));
  const binding = await issueBinding({ ownerKey: keys.owner.privateJwk, agentDid: keys.agent.did, expiresAt: at + DAY_MS }, { clock: () => at });
  if (!binding.ok) throw new Error(`binding not issued: ${binding.reason}`);
  fs.seed(`${STORE}/binding.json`, JSON.stringify({ v: 1, credential: binding.value.credential }));

  const payer = options.signerAddress ?? PAYER;
  const mandateIds: string[] = [];
  const credentials: string[] = [];
  for (const given of options.mandateCredentials ?? []) {
    mandateIds.push(given.id);
    credentials.push(given.credential);
  }
  const toIssue = options.mandateCredentials !== undefined ? [] : (options.mandates ?? [{ counterparty: LIBRARY }]);
  for (const m of toIssue) {
    const limits: PaymentMandateLimits = {
      action: PAYMENT_ACTION,
      counterparty: m.counterparty,
      maxAmountPerPayment: m.maxAmountPerPayment ?? DEMO_LIMITS.maxAmountPerPayment,
      maxAmountPerDay: m.maxAmountPerDay ?? DEMO_LIMITS.maxAmountPerDay,
      payerAddress: options.mandatePayer ?? PAYER,
      notBefore: at - DAY_MS,
      notAfter: at + 7 * DAY_MS,
    };
    const issued = await issueMandate({ ownerKey: keys.owner.privateJwk, agentDid: keys.agent.did, limits, expiresAt: at + DAY_MS }, { clock: () => at });
    if (!issued.ok) throw new Error(`mandate not issued: ${issued.reason}`);
    mandateIds.push(issued.value.id);
    credentials.push(issued.value.credential);
  }
  fs.seed(`${STORE}/${MANDATES_FILE}`, serializeMandateStore(credentials));

  if (options.person !== false) {
    const person = await issuePersonCredential(
      { registryKey: keys.registry.privateJwk, ownerDid: keys.owner.did, claims: { name: 'Ada Lovelace' }, expiresAt: at + DAY_MS },
      { clock: () => at - 5000 },
    );
    if (!person.ok) throw new Error(`person not issued: ${person.reason}`);
    const presented = await createPersonPresentation({ credential: person.value.credential });
    if (!presented.ok) throw new Error(`person not presented: ${presented.reason}`);
    fs.seed(`${STORE}/${PERSON_FILE}`, serializePersonStore(presented.value.presentation));
  }
  if (options.cachedList !== undefined) {
    fs.seed(`${STORE}/revocation-cache.json`, JSON.stringify({ v: 1, owners: { [keys.owner.did]: options.cachedList } }));
  }

  // The owner's phone and the owner's settings, in the fake network.
  const botToken = `${Math.floor(Math.random() * 1e6)}:${Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(12))).toString('hex')}`;
  const env: Record<string, string> = {
    TTT_AGENT_STORE: STORE,
    TTT_GUARD_LOG: LOG,
    TTT_RELAY_ORIGIN: RELAY,
    TTT_WALLET_URL: 'https://wallet.example',
    TTT_TELEGRAM_BOT_TOKEN: botToken,
    TTT_TELEGRAM_CHAT_ID: '4242',
    TTT_REGISTRY_DID: keys.registry.did,
    ...(options.online === false ? {} : { TTT_REVOCATIONS_URL: REGISTRY }),
  };
  const loaded = loadPayConfig(env);
  if (!loaded.ok) throw new Error(`pay configuration invalid: ${loaded.error.code}`);

  let answer: OwnerAnswer = options.answer ?? 'approve';
  const challenges: Challenge[] = [];
  const registryCalls: string[] = [];
  const net: Network = {
    async request(req) {
      if (req.url.startsWith(REGISTRY)) {
        registryCalls.push(req.url);
        const res = await hosts.registry.fetch(
          new Request(req.url, { method: req.method, ...(req.body !== undefined ? { body: req.body } : {}), headers: req.headers ?? {} }),
        );
        return { status: res.status, body: await res.text(), headers: {} };
      }
      if (req.url.startsWith('https://api.telegram.org/')) return { status: 200, body: '{}', headers: {} };
      if (!req.url.startsWith(RELAY)) throw new NetworkError('connect');
      if (req.method === 'POST') {
        challenges.push((JSON.parse(req.body ?? '{}') as { challenge: Challenge }).challenge);
        return { status: 201, body: JSON.stringify({ id: challengeId(challenges.length - 1) }), headers: {} };
      }
      const index = challenges.findIndex((_, i) => req.url.includes(challengeId(i)));
      const challenge = challenges[index];
      if (challenge === undefined) return { status: 404, body: '', headers: {} };
      // The Owner's phone: signs, or declines, with the Owner's key through the Seal.
      const signed = await (answer === 'decline' ? signChallengeDecline : signChallenge)({ ownerKey: keys.owner.privateJwk, challenge });
      if (!signed.ok) throw new Error('owner signature failed');
      return { status: 200, body: JSON.stringify({ jws: signed.value.jws }), headers: {} };
    },
  };
  const deps: PayDeps = {
    clock,
    net,
    fs,
    stdin: { chunks: async function* () {} },
    proc: fakeProcess(env),
    random: (bytes) => globalThis.crypto.getRandomValues(new Uint8Array(bytes)),
  };

  let signerCalls = 0;
  const real = options.signer;
  const signer: ClientEvmSigner =
    real !== undefined
      ? {
          address: real.address,
          signTypedData: async (message) => {
            signerCalls += 1;
            return real.signTypedData(message);
          },
        }
      : {
          address: payer as `0x${string}`,
          async signTypedData(): Promise<`0x${string}`> {
            signerCalls += 1;
            return `0x${'cd'.repeat(65)}`;
          },
        };

  const seen: SeenRequest[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    let request = new Request(input, init);
    const paid = request.headers.has('payment-signature') || request.headers.has('x-payment');
    if (paid && options.tamper !== undefined) request = await options.tamper(request);
    const origin = new URL(request.url).origin;
    const host = origin === LIBRARY ? hosts.library?.app : origin === PLAIN ? hosts.plain : undefined;
    if (host === undefined) throw new Error('unknown shop');
    const response = await host.fetch(request);
    seen.push({ url: request.url, paid, headers: request.headers, status: response.status, responseHeaders: response.headers });
    return response;
  }) as typeof fetch;

  const tool = createPayTool({ deps, config: loaded.value, signer, fetchImpl });
  return {
    tool,
    fs,
    mandateIds,
    mandateCredentials: mandateIds.map((id, i) => ({ id, credential: credentials[i] as string })),
    seen,
    challenges,
    signerCalls: () => signerCalls,
    registryCalls,
    setAnswer: (next) => {
      answer = next;
    },
  };
}

// ---- the whole world ----

export interface World {
  readonly clock: FakeClock;
  readonly keys: Keys;
  readonly hosts: Hosts;
  readonly facilitator: FacilitatorSpy;
  /** The Library's data directory (ledger, revocation cache). */
  readonly libraryDir: string;
  /** The Registry's data directory (revocation lists). */
  readonly registryDir: string;
  readonly library: () => Gatekeeper;
  agent(options?: Partial<Omit<AgentOptions, 'keys' | 'clock' | 'hosts'>>): Promise<Agent>;
  /** The Wallet signs the owner's list and publishes it. */
  publish(ids: readonly string[], version: number): Promise<{ status: number; jws: string }>;
  restartLibrary(): void;
  restartRegistry(): Promise<void>;
  close(): Promise<void>;
}

export async function createWorld(): Promise<World> {
  const [owner, agent, registry] = await Promise.all([makeKey(), makeKey(), makeKey()]);
  const keys: Keys = { owner, agent, registry };
  const clock = createFakeClock();
  const root = await mkdtemp(join(tmpdir(), 'ttt-gatekeeper-e2e-'));
  const libraryDir = join(root, 'library');
  const registryDir = join(root, 'registry');
  const facilitator = createFacilitatorSpy();
  const registryHost = await createRegistryHost(registryDir, registry, clock);
  const hosts: Hosts = { registry: registryHost, plain: createPlainShop(facilitator) };
  const open = (): Gatekeeper =>
    startLibrary({ dataDir: libraryDir, clock, registry: registryHost, registryDid: registry.did, facilitator });
  hosts.library = open();
  return {
    clock,
    keys,
    hosts,
    facilitator,
    libraryDir,
    registryDir,
    library: () => {
      if (hosts.library === undefined) throw new Error('no library');
      return hosts.library;
    },
    agent: (options = {}) => createAgent({ ...options, keys, clock, hosts }),
    publish: (ids, version) => publishRevocations(registryHost, owner, ids, version, clock),
    restartLibrary: () => {
      hosts.library = open();
    },
    restartRegistry: () => registryHost.restart(),
    close: () => rm(root, { recursive: true, force: true }),
  };
}

// ---- helpers for the tests ----

/** Replaces the payer inside the `PAYMENT-SIGNATURE` header: an agent that pays from another purse. */
export function withPayer(address: string): (request: Request) => Request {
  return (request) => {
    const header = request.headers.get('payment-signature');
    if (header === null) return request;
    const payload = decodePaymentSignatureHeader(header) as unknown as { payload: { authorization: { from: string } } };
    payload.payload.authorization.from = address;
    const headers = new Headers(request.headers);
    headers.set('payment-signature', encodePaymentSignatureHeader(payload as never));
    return new Request(request, { headers });
  };
}

/** Removes a header from the paid request: an agent that keeps back what it was given. */
export function withoutHeader(name: string): (request: Request) => Request {
  return (request) => {
    const headers = new Headers(request.headers);
    headers.delete(name);
    return new Request(request, { headers });
  };
}

/** Names of the request headers that start with `ttt-`, over every request seen. */
export function tttHeaderNames(seen: readonly SeenRequest[]): string[] {
  return seen.flatMap((r) => [...r.headers.keys()].filter((k) => k.startsWith('ttt-')));
}
