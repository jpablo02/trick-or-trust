// Feature: one-qr-connect, Properties 1, 2 and 3 (input handling of `ttt-pay connect`).
// Fake seams only: the memory file system, the virtual clock and a recording network from the command world.
import { NetworkError, type Network } from '@trick-or-trust/guard';
import { decodeConnectPayload, type ConnectPayload } from '@trick-or-trust/guard/wire';
import { canonicalOrigin, formatUsdc, MAX_PAYMENT_UNITS, parseUsdc } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { generatePrivateKey } from 'viem/accounts';
import { beforeAll, describe, expect, it } from 'vitest';
import { addressOf, PAY_KEY_FILE, payKeyV1, printPayKeyFile } from '../pay-key.js';
import { createCommandWorld } from '../testing/cli-world.js';
import { makeKey, type TestKey } from '../testing/credentials.js';
import { CONNECT_MESSAGES, parseConnectArgs, runConnect, type ConnectOptions } from './connect.js';

const RUNS = 100;
const STORE = '/store';
const RELAY = 'https://relay.example';
const SHOP = 'https://shop.example';
const offerId = (n: number): string => String(n).padStart(43, 'A');

let agent: TestKey;
let payKeyText: string;
let payer: string;

beforeAll(async () => {
  agent = await makeKey();
  const key = generatePrivateKey();
  payer = addressOf(key);
  payKeyText = printPayKeyFile(payKeyV1(key));
});

interface Net {
  readonly net: Network;
  readonly calls: { method: string; url: string }[];
}

/** A Relay that accepts every offer and never delivers a credential. */
function recordingNet(): Net {
  const calls: Net['calls'] = [];
  let posted = 0;
  return {
    calls,
    net: {
      async request(req) {
        calls.push({ method: req.method, url: req.url });
        if (!req.url.startsWith(RELAY)) throw new NetworkError('connect');
        if (req.method === 'POST') return { status: 201, body: JSON.stringify({ id: offerId(posted++) }), headers: {} };
        return { status: 204, body: '', headers: {} };
      },
    },
  };
}

interface Setup {
  readonly env?: Record<string, string | undefined>;
  readonly agentKey?: 'ok' | 'missing' | 'garbage';
  readonly payKey?: boolean;
}

function build(setup: Setup = {}) {
  const env: Record<string, string> = { TTT_AGENT_STORE: STORE, TTT_RELAY_ORIGIN: RELAY, TTT_SHOP_ORIGIN: SHOP };
  for (const [k, v] of Object.entries(setup.env ?? {})) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  const recorder = recordingNet();
  const world = createCommandWorld({ env, net: recorder.net });
  const kind = setup.agentKey ?? 'ok';
  if (kind === 'ok') world.fs.seed(`${STORE}/agent-key.json`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }));
  if (kind === 'garbage') world.fs.seed(`${STORE}/agent-key.json`, 'garbage');
  if (setup.payKey !== false) world.fs.seed(`${STORE}/${PAY_KEY_FILE}`, payKeyText);
  const run = (options: ConnectOptions) =>
    runConnect({ ...world.deps, tty: { isInteractive: () => false, readLine: async () => undefined } }, options);
  return { world, calls: recorder.calls, run };
}

const stderrOf = (w: ReturnType<typeof build>): string => w.world.collected.stderr.join('');

function payloadFrom(w: ReturnType<typeof build>): ConnectPayload {
  const line = w.world.collected.stdout.join('').split('\n').find((l) => l.startsWith('trickortrust://connect?'));
  expect(line, 'the Connect_Payload line').toBeDefined();
  const decoded = decodeConnectPayload(line);
  expect(decoded.ok).toBe(true);
  return (decoded as { ok: true; value: ConnectPayload }).value;
}

// ---- generators ----

/** USDC text for `units`, with the fraction trimmed or padded to 6 digits. */
function usdcText(units: bigint, padded: boolean): string {
  const whole = units / 1_000_000n;
  const frac = (units % 1_000_000n).toString().padStart(6, '0');
  if (padded) return `${whole}.${frac}`;
  const trimmed = frac.replace(/0+$/, '');
  return trimmed === '' ? `${whole}` : `${whole}.${trimmed}`;
}

const days = fc.constantFrom('7', '30', '90');
const origin = fc
  .tuple(fc.constantFrom('https', 'http'), fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9]{0,10}$/), fc.constantFrom('example', 'test', 'dev'), fc.option(fc.integer({ min: 1024, max: 65535 }), { nil: undefined }))
  .map(([scheme, label, tld, port]) => `${scheme}://${scheme === 'http' ? 'localhost' : `${label}.${tld}`}${port === undefined ? '' : `:${port}`}`)
  .filter((o) => canonicalOrigin(o).ok);

// ---- Property 1 ----

describe('Feature: one-qr-connect, Property 1: Connect_Command fails closed before any network call', () => {
  const badAmountText = fc.constantFrom('1e3', '-1', 'abc', '.5', '1,5', '0.1234567', '1.', ' 1', '01', '0x10');
  const badOrigin = fc.constantFrom('ftp://shop.example', 'shop.example', 'http://shop.example', 'not a url', 'https://', 'javascript:alert(1)');

  const badOriginStrict = badOrigin.filter((o) => o !== 'http://shop.example');

  interface Scenario {
    readonly setup: Setup;
    readonly options: ConnectOptions;
    readonly code: 1 | 2;
    readonly message: string;
  }

  const scenarios: fc.Arbitrary<Scenario> = fc.oneof(
    fc.constant<Scenario>({ setup: { agentKey: 'missing' }, options: {}, code: 1, message: CONNECT_MESSAGES.keyMissing }),
    fc.constant<Scenario>({ setup: { agentKey: 'garbage' }, options: {}, code: 1, message: CONNECT_MESSAGES.keyUnreadable }),
    fc.constant<Scenario>({ setup: { payKey: false }, options: {}, code: 1, message: CONNECT_MESSAGES.payKeyMissing }),
    fc.constant<Scenario>({ setup: { env: { TTT_RELAY_ORIGIN: undefined } }, options: {}, code: 1, message: CONNECT_MESSAGES.relayMissing }),
    fc.constant<Scenario>({ setup: { env: { TTT_RELAY_ORIGIN: '' } }, options: {}, code: 1, message: CONNECT_MESSAGES.relayMissing }),
    badOrigin.map<Scenario>((relay) => ({ setup: { env: { TTT_RELAY_ORIGIN: relay } }, options: {}, code: 1, message: CONNECT_MESSAGES.relayInvalid })),
    badOrigin.map<Scenario>((relay) => ({ setup: {}, options: { relayOrigin: relay }, code: 1, message: CONNECT_MESSAGES.relayInvalid })),
    fc.constant<Scenario>({ setup: { env: { TTT_SHOP_ORIGIN: undefined } }, options: {}, code: 1, message: CONNECT_MESSAGES.counterpartyMissing }),
    // canonicalOrigin (used for TTT_SHOP_ORIGIN and --counterparty) accepts plain http for any host, so that is not "bad" here.
    badOriginStrict.map<Scenario>((shop) => ({ setup: { env: { TTT_SHOP_ORIGIN: shop } }, options: {}, code: 1, message: CONNECT_MESSAGES.shopOriginInvalid })),
    // Malformed flags exit 2 with the usage text.
    fc.integer({ min: -1000, max: 1000 }).filter((n) => ![7, 30, 90].includes(n)).map<Scenario>((n) => ({ setup: {}, options: { days: String(n) }, code: 2, message: CONNECT_MESSAGES.usage })),
    fc.string().filter((s) => !['7', '30', '90'].includes(s)).map<Scenario>((s) => ({ setup: {}, options: { days: s }, code: 2, message: CONNECT_MESSAGES.usage })),
    badAmountText.map<Scenario>((t) => ({ setup: {}, options: { maxPerPaymentUsdc: t }, code: 2, message: CONNECT_MESSAGES.usage })),
    badAmountText.map<Scenario>((t) => ({ setup: {}, options: { maxPerDayUsdc: t }, code: 2, message: CONNECT_MESSAGES.usage })),
    badOriginStrict.map<Scenario>((o) => ({ setup: {}, options: { counterparty: o }, code: 2, message: CONNECT_MESSAGES.usage })),
    // Amount rules exit 1 and name the offending flag.
    fc.constantFrom('0', '0.0', '0.000000').map<Scenario>((t) => ({
      setup: {},
      options: { maxPerPaymentUsdc: t },
      code: 1,
      message: CONNECT_MESSAGES.amountZero.replace('{field}', '--max-per-payment'),
    })),
    fc.constantFrom('0', '0.0', '0.000000').map<Scenario>((t) => ({
      setup: {},
      options: { maxPerDayUsdc: t },
      code: 1,
      message: CONNECT_MESSAGES.amountZero.replace('{field}', '--max-per-day'),
    })),
    fc
      .tuple(fc.integer({ min: 1, max: MAX_PAYMENT_UNITS - 1 }), fc.integer({ min: 1, max: MAX_PAYMENT_UNITS }), fc.boolean())
      .filter(([a, b]) => a < b)
      .map<Scenario>(([smaller, bigger, padded]) => ({
        setup: {},
        options: { maxPerPaymentUsdc: usdcText(BigInt(bigger), padded), maxPerDayUsdc: usdcText(BigInt(smaller), padded) },
        code: 1,
        message: CONNECT_MESSAGES.perPaymentAboveDay,
      })),
  );

  it('makes zero network calls, exits with the documented code and names the problem', async () => {
    await fc.assert(
      fc.asyncProperty(scenarios, async (s) => {
        const w = build(s.setup);
        const code = await w.run(s.options);
        expect(code).toBe(s.code);
        expect(w.calls).toEqual([]);
        expect(stderrOf(w)).toContain(s.message.trimEnd());
        expect(w.world.collected.stdout).toEqual([]);
      }),
      { numRuns: RUNS * 3 },
    );
  });

  it('parseConnectArgs rejects unknown, repeated and valueless flags (the CLI then exits 2)', () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1 }).filter((s) => !s.startsWith('--')), (name) => {
        expect(parseConnectArgs([`--${name}`, 'x']).ok).toBe(false);
        expect(parseConnectArgs(['--days']).ok).toBe(false);
        expect(parseConnectArgs(['--days', '7', '--days=7']).ok).toBe(false);
      }),
      { numRuns: RUNS },
    );
  });
});

// ---- Property 2 ----

describe('Feature: one-qr-connect, Property 2: limits flags override defaults exactly', () => {
  const flagSets = fc
    .record({
      counterparty: fc.option(origin, { nil: undefined }),
      perPayment: fc.option(fc.integer({ min: 1, max: 5_000_000 }), { nil: undefined }),
      perDay: fc.option(fc.integer({ min: 1, max: 5_000_000 }), { nil: undefined }),
      days: fc.option(days, { nil: undefined }),
      padded: fc.boolean(),
    })
    .filter((f) => (f.perPayment ?? 20_000) <= (f.perDay ?? 100_000));

  it('the posted payload carries each flag value, and the documented default where a flag is absent', async () => {
    await fc.assert(
      fc.asyncProperty(flagSets, async (f) => {
        const w = build();
        const options: ConnectOptions = {
          ...(f.counterparty !== undefined ? { counterparty: f.counterparty } : {}),
          ...(f.perPayment !== undefined ? { maxPerPaymentUsdc: usdcText(BigInt(f.perPayment), f.padded) } : {}),
          ...(f.perDay !== undefined ? { maxPerDayUsdc: usdcText(BigInt(f.perDay), f.padded) } : {}),
          ...(f.days !== undefined ? { days: f.days } : {}),
        };
        // No credential ever arrives, so the command times out with exit 1 after it showed the payload.
        expect(await w.run(options)).toBe(1);
        const payload = payloadFrom(w);
        const expectedCounterparty = f.counterparty === undefined ? SHOP : (canonicalOrigin(f.counterparty) as { value: string }).value;
        expect(payload.counterparty).toBe(expectedCounterparty);
        expect(payload.maxPerPayment).toBe(String(f.perPayment ?? 20_000));
        expect(payload.maxPerDay).toBe(String(f.perDay ?? 100_000));
        expect(payload.days).toBe(f.days ?? '90');
        expect(payload.payer).toBe(payer);
        expect(payload.did).toBe(agent.did);
        expect(payload.relay).toBe(RELAY);
        // Three offers were posted: the binding, the mandate and (wallet-push) the push offer.
        expect(w.calls.filter((c) => c.method === 'POST')).toHaveLength(3);
        expect(payload.bindingId).not.toBe(payload.mandateId);
      }),
      { numRuns: RUNS },
    );
  });

  it('a --days value outside 7, 30 and 90 exits 2 before any network call', async () => {
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.integer({ min: -5, max: 400 }).map(String), fc.string()).filter((d) => !['7', '30', '90'].includes(d)), async (d) => {
        const w = build();
        expect(await w.run({ days: d })).toBe(2);
        expect(w.calls).toEqual([]);
      }),
      { numRuns: RUNS },
    );
  });
});

// ---- Property 3 ----

describe('Feature: one-qr-connect, Property 3: USDC amount conversion is exact and round-trips', () => {
  const units = fc.oneof(fc.integer({ min: 1, max: MAX_PAYMENT_UNITS }), fc.constantFrom(1, 999_999, 1_000_000, 100_000, 20_000, MAX_PAYMENT_UNITS));

  it('formatting an integer and parsing it back, in the Seal and through the command, gives the same integer', async () => {
    await fc.assert(
      fc.asyncProperty(units, fc.boolean(), async (n, padded) => {
        expect(parseUsdc(formatUsdc(n))).toBe(n);
        const text = usdcText(BigInt(n), padded);
        expect(parseUsdc(text)).toBe(n);
        const w = build();
        expect(await w.run({ maxPerPaymentUsdc: text, maxPerDayUsdc: text })).toBe(1);
        const payload = payloadFrom(w);
        expect(payload.maxPerPayment).toBe(String(n));
        expect(payload.maxPerDay).toBe(String(n));
        expect(parseUsdc(formatUsdc(Number(payload.maxPerPayment)))).toBe(n);
      }),
      { numRuns: RUNS },
    );
  });

  it('decimal texts that floats get wrong are exact (whole and fraction are summed as integers)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 999 }), fc.integer({ min: 0, max: 999_999 }), async (whole, frac) => {
        fc.pre(whole * 1_000_000 + frac > 0);
        const text = `${whole}.${String(frac).padStart(6, '0')}`;
        const expected = BigInt(whole) * 1_000_000n + BigInt(frac);
        const w = build();
        expect(await w.run({ maxPerPaymentUsdc: text, maxPerDayUsdc: text })).toBe(1);
        expect(payloadFrom(w).maxPerPayment).toBe(expected.toString());
      }),
      { numRuns: RUNS },
    );
    // Classic float traps: 0.1 + 0.2 and 1.005 * 1000 style values.
    for (const [text, expected] of [['0.1', '100000'], ['0.2', '200000'], ['0.3', '300000'], ['1.005', '1005000'], ['0.000001', '1'], ['999.999999', '999999999']] as const) {
      const w = build();
      expect(await w.run({ maxPerPaymentUsdc: text, maxPerDayUsdc: text })).toBe(1);
      expect(payloadFrom(w).maxPerPayment).toBe(expected);
    }
  });

  it('more than 6 decimals is rejected with exit 2 before any network call', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 999 }), fc.stringMatching(/^[0-9]{7,12}$/), async (whole, frac) => {
        const w = build();
        expect(await w.run({ maxPerPaymentUsdc: `${whole}.${frac}` })).toBe(2);
        expect(w.calls).toEqual([]);
      }),
      { numRuns: RUNS },
    );
  });
});
