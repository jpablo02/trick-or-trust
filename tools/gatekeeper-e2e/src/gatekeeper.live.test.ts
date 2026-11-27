// Opt-in live tests of the Lab Library on Base Sepolia (gatekeeper spec task 9.2, Requirement 21.8). TESTNET ONLY.
// Skipped unless TTT_LIVE=1, so `pnpm -r test` never needs a wallet and never touches the network.
//
// What they need (nothing here is created for you):
//   TTT_LIVE=1                 turns the suite on.
//   Pay_Key                    the real payment key from `ttt-pay keygen`, read through the normal agent store
//                              (TTT_AGENT_STORE, default ~/.trick-or-trust/agent) and used only by the lazy signer.
//                              The key is never read here, printed, logged or copied.
//   Funded address             the Payer_Address that `ttt-pay keygen` prints needs at least 0.04 test USDC on Base
//                              Sepolia (eip155:84532, asset 0x036CbD53842c5426634e7929541eC2318f3dCF7e): one page
//                              (0.01) and one notebook (0.03). Faucet: https://faucet.circle.com. No ETH is needed.
//   TTT_LIVE_PAY_TO            a public testnet address that receives the payments (an address only, never a key).
//   Internet                   the Library settles through the public facilitator https://x402.org/facilitator.
//
// What is real and what is faked:
//   Real: the Library and its Gatekeeper, the Registry routes, the pay tool, the Pay_Key signer, the x402 client,
//   the public facilitator, the Base Sepolia settlement and the clock.
//   Fake: the Owner side. The Owner key, the binding, the mandate and the approval come from the Seal in `world.ts`
//   (the fake Relay and phone), and the Library and the Registry run in this process. The real-device run with the
//   real Wallet and Crew is task 9.3, an Owner action.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDpapi, createProcessRunner, resolveStoreDir } from '@trick-or-trust/guard';
import type { Dpapi } from '@trick-or-trust/guard';
import { createLazySigner, createPayFs, readPayKeyPublic } from '@trick-or-trust/pay';
import type { PayError, PayResult } from '@trick-or-trust/pay';
import { PAYMENT_ASSET, PAYMENT_NETWORK } from '@trick-or-trust/seal';
import { HTTPFacilitatorClient } from '@x402/core/server';
import type { FacilitatorClient } from '@x402/core/server';
import type { ClientEvmSigner } from '@x402/evm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEMO_LIMITS,
  LIBRARY,
  NOTEBOOK_PATH,
  NOTEBOOK_PRICE,
  PAGE_PATH,
  PAGE_PRICE,
  createRegistryHost,
  makeKey,
  publishRevocations,
  startLibrary,
  withoutHeader,
} from './world.js';
import type { Agent, FakeClock, Hosts, Keys } from './world.js';
import { createAgent } from './world.js';
import type { Gatekeeper } from '@trick-or-trust/gatekeeper';

const LIVE = process.env['TTT_LIVE'] === '1';
const TEST_TIMEOUT_MS = 120_000;
/** The public testnet facilitator the Library uses by default. */
const FACILITATOR_URL = 'https://x402.org/facilitator';

/** The real clock, shaped like the fake one. `advance` does nothing. */
const realClock: FakeClock = {
  now: () => Date.now(),
  advance: () => undefined,
  sleep: (ms, signal) =>
    new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, Math.max(0, ms));
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new Error('aborted'));
        },
        { once: true },
      );
    }),
};

/** The public facilitator with a counter on `verify` and `settle`: a refusal must leave both where they were. */
function countingFacilitator(): { facilitator: FacilitatorClient; calls: { verify: number; settle: number } } {
  const inner = new HTTPFacilitatorClient({ url: FACILITATOR_URL });
  const calls = { verify: 0, settle: 0 };
  const facilitator = {
    getSupported: () => inner.getSupported(),
    verify: (payload: never, requirements: never) => {
      calls.verify += 1;
      return inner.verify(payload, requirements);
    },
    settle: (payload: never, requirements: never) => {
      calls.settle += 1;
      return inner.settle(payload, requirements);
    },
  } as unknown as FacilitatorClient;
  return { facilitator, calls };
}

describe.skipIf(!LIVE)('live: the Lab Library on Base Sepolia (testnet only)', () => {
  let signer: ClientEvmSigner;
  let keys: Keys;
  let hosts: Hosts;
  let calls: { verify: number; settle: number };
  let root: string;

  beforeAll(async () => {
    const payTo = process.env['TTT_LIVE_PAY_TO'];
    if (payTo === undefined || !/^0x[0-9a-fA-F]{40}$/.test(payTo)) throw new Error('Set TTT_LIVE_PAY_TO to a public testnet address.');

    const fs = createPayFs();
    const storeDir = resolveStoreDir(fs, process.env['TTT_AGENT_STORE']);
    const dpapi: Dpapi | undefined = fs.platform() === 'win32' ? createDpapi(createProcessRunner(), process.env['SystemRoot']) : undefined;
    const publicPart = await readPayKeyPublic(fs, storeDir);
    if (!publicPart.ok) throw new Error('No Pay_Key in the agent store. Run `ttt-pay keygen` and fund the address first.');
    const lazy = await createLazySigner({ fs, storeDir, dpapi });
    if (!lazy.ok) throw new Error('The Pay_Key cannot be read (key_unreadable).');
    signer = lazy.signer;

    const [owner, agent, registry] = await Promise.all([makeKey(), makeKey(), makeKey()]);
    keys = { owner, agent, registry };
    root = await mkdtemp(join(tmpdir(), 'ttt-gatekeeper-live-'));
    const registryHost = await createRegistryHost(join(root, 'registry'), registry, realClock);
    const counting = countingFacilitator();
    calls = counting.calls;
    const library: Gatekeeper = startLibrary({
      dataDir: join(root, 'library'),
      clock: realClock,
      registry: registryHost,
      registryDid: registry.did,
      facilitator: counting.facilitator,
      payTo,
    });
    hosts = { registry: registryHost, library };
    // The Wallet's first (empty) list, as on the first mandate delivery: the Library fails closed without one.
    const first = await publishRevocations(registryHost, owner, [], 1, realClock);
    expect(first.status).toBe(204);
  }, 60_000);

  afterAll(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  /** An agent with the demo mandate for the Library, naming the real payer, and the real signer. */
  const newAgent = (extra: { answer?: 'approve' | 'decline'; tamper?: (request: Request) => Request } = {}): Promise<Agent> =>
    createAgent({
      keys,
      clock: realClock,
      hosts,
      signer,
      mandatePayer: signer.address,
      issuedAt: Date.now(),
      mandates: [{ counterparty: LIBRARY, ...DEMO_LIMITS }],
      ...extra,
    });

  it(
    'buys a page inside the demo mandate: the Owner is not asked, one settlement on Base Sepolia',
    async () => {
      const agent = await newAgent();
      const before = { ...calls };
      const out = (await agent.tool.pay(`${LIBRARY}${PAGE_PATH}`)) as PayResult | PayError;
      await agent.tool.settled();
      expect(out).toMatchObject({ ok: true, status: 200, paid: true, untrusted: true, payment: { amount: String(PAGE_PRICE), network: PAYMENT_NETWORK } });
      expect(agent.signerCalls()).toBe(1);
      expect(agent.challenges).toHaveLength(0);
      expect(calls).toEqual({ verify: before.verify + 1, settle: before.settle + 1 });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'buys a notebook over the per-payment limit with the Owner\u2019s approval: one settlement on Base Sepolia',
    async () => {
      const agent = await newAgent({ answer: 'approve' });
      const before = { ...calls };
      const out = (await agent.tool.pay(`${LIBRARY}${NOTEBOOK_PATH}`)) as PayResult | PayError;
      await agent.tool.settled();
      expect(out).toMatchObject({ ok: true, paid: true, payment: { amount: String(NOTEBOOK_PRICE), network: PAYMENT_NETWORK } });
      expect(agent.challenges).toHaveLength(1);
      expect(agent.seen.find((r) => r.paid)?.headers.has('ttt-approval')).toBe(true);
      expect(calls).toEqual({ verify: before.verify + 1, settle: before.settle + 1 });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'refuses an agent that keeps back the Owner\u2019s approval, before the facilitator sees anything',
    async () => {
      const agent = await newAgent({ answer: 'approve', tamper: withoutHeader('ttt-approval') });
      const before = { ...calls };
      const out = (await agent.tool.pay(`${LIBRARY}${NOTEBOOK_PATH}`)) as PayError;
      expect(out).toMatchObject({ ok: false, code: 'gatekeeper_rejected' });
      expect(agent.seen.filter((r) => r.paid).map((r) => r.status)).toEqual([402]);
      expect(calls).toEqual(before);
    },
    TEST_TIMEOUT_MS,
  );

  it('uses only Base Sepolia test USDC', () => {
    expect(PAYMENT_NETWORK).toBe('eip155:84532');
    expect(PAYMENT_ASSET.toLowerCase()).toBe('0x036cbd53842c5426634e7929541ec2318f3dcf7e');
  });
});
