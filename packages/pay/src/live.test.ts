// Opt-in live tests for `ttt-pay` on Base Sepolia (agent-payments task 9.1). TESTNET ONLY. Skipped unless TTT_LIVE=1,
// so `pnpm -r test` never runs them, never needs a wallet and never touches the network.
//
// What they need (nothing here is created for you):
//   TTT_LIVE=1                  turns the suite on.
//   Pay_Key                     the real payment key from `ttt-pay keygen`, read through the normal store
//                               (TTT_AGENT_STORE, default ~/.trick-or-trust/agent) and used only by the lazy signer.
//                               The key is never read here, printed, logged or copied.
//   Funded address              the Payer_Address that `ttt-pay keygen` prints (run `ttt-pay keygen` again to see it)
//                               needs at least 0.02 test USDC on Base Sepolia (eip155:84532, asset
//                               0x036CbD53842c5426634e7929541eC2318f3dCF7e): two payments of 0.01 USDC.
//                               Get it at https://faucet.circle.com (USDC, Base Sepolia). No ETH is needed.
//   The seller                  tools/x402-spike, the same seller as the spike: GET /paid costs 0.01 USDC.
//                               Build it once (`pnpm --filter @trick-or-trust/x402-spike build`) and create
//                               ~/.trick-or-trust/x402-spike.env with MERCHANT_ADDRESS (its `pnpm gen-keys` does this).
//                               These tests start `node dist/server.js` themselves on http://localhost:4021 unless a
//                               seller already answers at TTT_LIVE_SELLER_URL (default http://localhost:4021/paid).
//   Internet                    the seller settles through the public facilitator https://x402.org/facilitator.
//
// What is real and what is faked:
//   Real: the seller, the facilitator, the Pay_Key signer, the official x402 client, the Guard's askOwner and the Seal.
//   Fake: the Owner side. A live mandate needs the Owner's signature and an approval needs the Owner's phone, so the
//   Owner key, the binding, the mandates, the Relay and Telegram are the same fakes the integration tests use
//   (`testing/world.ts`). The real-device version (real Wallet, Relay and Telegram) is task 9.2, an Owner action.
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createDpapi, createProcessRunner, resolveStoreDir, type Dpapi } from '@trick-or-trust/guard';
import { PAYMENT_ASSET, PAYMENT_NETWORK } from '@trick-or-trust/seal';
import type { ClientEvmSigner } from '@x402/evm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPayFs } from './adapters.js';
import { createPayTool } from './pay-tool.js';
import { readPayKeyPublic } from './pay-key.js';
import { createLazySigner } from './signer.js';
import { createSeller, createWorld, goodAccept, OTHER_ASSET, OTHER_NETWORK, SHOP_URL, type World, type WorldOptions } from './testing/world.js';
import type { PayError, PayResult } from './index.js';

const LIVE = process.env['TTT_LIVE'] === '1';
const SELLER_URL = process.env['TTT_LIVE_SELLER_URL'] ?? 'http://localhost:4021/paid';
const SELLER_ORIGIN = new URL(SELLER_URL).origin;
/** The spike seller charges $0.01 = 10000 USDC base units (6 decimals). */
const PRICE = 10_000;
const TEST_TIMEOUT_MS = 120_000;
const SPIKE_DIR = fileURLToPath(new URL('../../../tools/x402-spike/', import.meta.url));

/** Wraps the real signer to count how many signatures were made. The key stays inside the lazy signer. */
function counted(inner: ClientEvmSigner): { signer: ClientEvmSigner; calls: () => number } {
  let calls = 0;
  const signer: ClientEvmSigner = {
    address: inner.address,
    signTypedData: async (message) => {
      calls += 1;
      return inner.signTypedData(message);
    },
  };
  return { signer, calls: () => calls };
}

async function answers402(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(3000) })).status === 402;
  } catch {
    return false;
  }
}

describe.skipIf(!LIVE)('live: ttt-pay on Base Sepolia (testnet only)', () => {
  let payer: string;
  let realSigner: ClientEvmSigner;
  let seller: ChildProcess | undefined;

  beforeAll(async () => {
    const fs = createPayFs();
    const storeDir = resolveStoreDir(fs, process.env['TTT_AGENT_STORE']);
    const dpapi: Dpapi | undefined = fs.platform() === 'win32' ? createDpapi(createProcessRunner(), process.env['SystemRoot']) : undefined;
    const publicPart = await readPayKeyPublic(fs, storeDir);
    if (!publicPart.ok) throw new Error('No Pay_Key in the agent store. Run `ttt-pay keygen` and fund the address first.');
    payer = publicPart.address;
    const lazy = await createLazySigner({ fs, storeDir, dpapi });
    if (!lazy.ok) throw new Error('The Pay_Key cannot be read (key_unreadable).');
    realSigner = lazy.signer;

    if (!(await answers402(SELLER_URL))) {
      seller = spawn(process.execPath, ['dist/server.js'], { cwd: SPIKE_DIR, stdio: 'ignore' });
      // The first requests can fail while the middleware syncs with the facilitator, so wait for a real 402.
      const until = Date.now() + 60_000;
      while (Date.now() < until && !(await answers402(SELLER_URL))) await new Promise((r) => setTimeout(r, 1000));
      if (!(await answers402(SELLER_URL))) throw new Error('The x402 spike seller did not start. Build tools/x402-spike and check its env file.');
    }
  }, 90_000);

  afterAll(() => {
    seller?.kill();
  });

  /** A world whose mandates name the real payer, plus a tool with the real signer. `fetchImpl` defaults to the real network. */
  async function setup(
    options: WorldOptions,
    fetchImpl?: typeof fetch,
  ): Promise<{ world: World; pay: (url: string) => Promise<PayResult | PayError>; signs: () => number; paidRequests: () => number }> {
    const world = await createWorld(options);
    const { signer, calls } = counted(realSigner);
    let paid = 0;
    const base = fetchImpl ?? fetch;
    // Counts the requests that carry a payment, to prove that a refused payment sent nothing.
    const watching = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers);
      if (headers.has('payment-signature') || headers.has('x-payment')) paid += 1;
      return base(input, init);
    }) as typeof fetch;
    const tool = createPayTool({ deps: world.deps, config: world.config, signer, fetchImpl: watching });
    return {
      world,
      pay: async (url) => {
        const out = await tool.pay(url);
        await tool.settled();
        return out;
      },
      signs: calls,
      paidRequests: () => paid,
    };
  }

  const mandateFor = (over: { maxAmountPerPayment: number; maxAmountPerDay: number }) => ({ counterparty: SELLER_ORIGIN, payerAddress: payer, ...over });

  it(
    'pays inside a mandate: signs once, settles on Base Sepolia, records the spend, Owner not asked',
    async () => {
      const { world, pay, signs } = await setup({ mandates: [mandateFor({ maxAmountPerPayment: 2 * PRICE, maxAmountPerDay: 10 * PRICE })] });
      const out = await pay(SELLER_URL);
      expect(out).toMatchObject({ ok: true, status: 200, paid: true, untrusted: true, payment: { amount: String(PRICE), network: PAYMENT_NETWORK } });
      expect(signs()).toBe(1);
      expect(world.challenges).toHaveLength(0);
      expect((await world.ledger()).map((e) => e.amount)).toEqual([PRICE]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'over the per-payment limit with an approval: the Owner is asked, then one payment is signed and the limits stay',
    async () => {
      const { world, pay, signs } = await setup({
        answer: 'approve',
        mandates: [mandateFor({ maxAmountPerPayment: PRICE / 2, maxAmountPerDay: 10 * PRICE })],
      });
      const out = await pay(SELLER_URL);
      expect(out).toMatchObject({ ok: true, paid: true, payment: { amount: String(PRICE) } });
      expect(world.challenges).toHaveLength(1);
      expect(signs()).toBe(1);
      expect((await world.ledger()).map((e) => e.amount)).toEqual([PRICE]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'over the per-payment limit with a decline: owner_declined, nothing signed, no paid request sent',
    async () => {
      const { world, pay, signs, paidRequests } = await setup({
        answer: 'decline',
        mandates: [mandateFor({ maxAmountPerPayment: PRICE / 2, maxAmountPerDay: 10 * PRICE })],
      });
      const out = await pay(SELLER_URL);
      expect(out).toMatchObject({ ok: false, code: 'owner_declined' });
      expect(world.challenges).toHaveLength(1);
      expect(signs()).toBe(0);
      expect(paidRequests()).toBe(0);
      expect(await world.ledger()).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'with no mandate: the Owner is asked and a decline signs nothing',
    async () => {
      const { world, pay, signs, paidRequests } = await setup({ answer: 'decline' });
      const out = await pay(SELLER_URL);
      expect(out).toMatchObject({ ok: false, code: 'owner_declined' });
      expect(world.challenges).toHaveLength(1);
      expect(signs()).toBe(0);
      expect(paidRequests()).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'with no mandate and no way to ask the Owner: config_missing, nothing signed',
    async () => {
      const { world, pay, signs, paidRequests } = await setup({ ownerSettings: false });
      const out = await pay(SELLER_URL);
      expect(out).toMatchObject({ ok: false, code: 'config_missing' });
      expect(world.challenges).toHaveLength(0);
      expect(signs()).toBe(0);
      expect(paidRequests()).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  // The spike seller only asks for Base Sepolia, so these two use the fake seller of the integration tests with the
  // real signer: a refusal must happen before the signer is ever called.
  it.each([
    ['another network', goodAccept({ network: OTHER_NETWORK })],
    ['another asset', goodAccept({ asset: OTHER_ASSET })],
    ['another network and asset', goodAccept({ network: OTHER_NETWORK, asset: OTHER_ASSET })],
  ] as const)(
    'a seller asking for %s is refused and nothing is signed',
    async (_name, accept) => {
      expect(accept['network'] === PAYMENT_NETWORK && accept['asset'] === PAYMENT_ASSET).toBe(false);
      const fake = createSeller({ accepts: [accept] });
      // The fake seller lives at https://shop.example, the default counterparty of the world's mandates.
      const { world, pay, signs } = await setup({ mandates: [{ payerAddress: payer, maxAmountPerPayment: 2 * PRICE, maxAmountPerDay: 10 * PRICE }] }, fake.fetchImpl);
      const out = await pay(SHOP_URL);
      expect(out).toMatchObject({ ok: false, code: 'requirements_unsupported' });
      expect(signs()).toBe(0);
      expect(fake.requests.filter((r) => r.paid)).toHaveLength(0);
      expect(world.challenges).toHaveLength(0);
      expect(await world.ledger()).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );
});
