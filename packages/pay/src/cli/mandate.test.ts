import { emptyRevocationList, revoke, serializeRevocationList, type MandateLimits } from '@trick-or-trust/seal';
import { NetworkError, type Network } from '@trick-or-trust/guard';
import fc from 'fast-check';
import { generatePrivateKey } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { MANDATES_FILE, MAX_MANDATES, parseMandateStore, serializeMandateStore } from '../mandate-store.js';
import { addressOf, PAY_KEY_FILE, payKeyV1, printPayKeyFile } from '../pay-key.js';
import { collectOut } from '../testing/cli-world.js';
import { DAY_MS, NOW, paymentLimits } from '../testing/arbitraries.js';
import { mandateFor } from '../testing/credentials.js';
import { createVirtualClock, type VirtualClock } from '../testing/memory-fs.js';
import { createWorld, challengeIdOf, STORE, RELAY, type World } from '../testing/world.js';
import type { CommandDeps } from './common.js';
import { CHECK_MESSAGES } from './mandate-intake.js';
import { runMandateImport } from './mandate-import.js';
import { runMandateReceive } from './mandate-receive.js';

interface Setup {
  readonly world: World;
  readonly deps: CommandDeps;
  readonly payer: `0x${string}`;
  readonly out: ReturnType<typeof collectOut>['collected'];
  readonly relay: FakeRelay;
  issue(over?: Partial<MandateLimits>): Promise<string>;
  stored(): string[];
}

interface FakeRelay {
  readonly net: Network;
  readonly requests: { method: string; url: string; headers: Record<string, string>; body: string | undefined; at: number }[];
  /** The credential the Relay hands over on poll number `afterPolls` (1-based). `undefined`: never. */
  deliver(credential: string | undefined, afterPolls?: number): void;
  postStatus: number;
}

function createRelay(clock: { now(): number }): FakeRelay {
  const requests: FakeRelay['requests'] = [];
  let credential: string | undefined;
  let after = 1;
  let polls = 0;
  const relay: FakeRelay = {
    requests,
    postStatus: 201,
    deliver(next, afterPolls = 1) {
      credential = next;
      after = afterPolls;
    },
    net: {
      async request(req) {
        requests.push({ method: req.method, url: req.url, headers: { ...(req.headers ?? {}) }, body: req.body, at: clock.now() });
        if (!req.url.startsWith(RELAY)) throw new NetworkError('connect');
        if (req.method === 'POST') {
          return relay.postStatus === 201
            ? { status: 201, body: JSON.stringify({ id: challengeIdOf(7) }), headers: {} }
            : { status: relay.postStatus, body: '', headers: {} };
        }
        polls += 1;
        if (credential !== undefined && polls >= after) return { status: 200, body: JSON.stringify({ credential }), headers: {} };
        return { status: 204, body: '', headers: {} };
      },
    },
  };
  return relay;
}

/**
 * sleep with a signal is a timeout guard (the binding check has one): it waits until aborted, so it never wins a race.
 * sleep without a signal is a poll pause: it moves the virtual time at once.
 */
function lazyTimeoutClock(base: VirtualClock): VirtualClock {
  return {
    ...base,
    sleep: (ms, signal) =>
      signal === undefined
        ? base.sleep(ms)
        : new Promise<void>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })),
  };
}

async function setup(options: { payKey?: boolean; bound?: boolean; env?: Record<string, string> } = {}): Promise<Setup> {
  const world = await createWorld({ ...(options.bound !== undefined ? { bound: options.bound } : {}), ...(options.env !== undefined ? { env: options.env } : {}) });
  const key = generatePrivateKey();
  const payer = addressOf(key);
  if (options.payKey !== false) world.fs.seed(`${STORE}/${PAY_KEY_FILE}`, printPayKeyFile(payKeyV1(key)));
  const clock = lazyTimeoutClock(createVirtualClock(NOW));
  const relay = createRelay(clock);
  const { out, collected } = collectOut();
  let counter = 0;
  const deps: CommandDeps = {
    fs: world.fs,
    proc: world.deps.proc,
    out,
    clock,
    net: relay.net,
    stdin: { chunks: async function* () {} },
    random: (bytes) => Uint8Array.from({ length: bytes }, (_, i) => (counter++ + i) & 255),
  };
  return {
    world,
    deps,
    payer,
    out: collected,
    relay,
    issue: async (over = {}) => (await mandateFor(world.owner, world.agent.did, paymentLimits({ payerAddress: payer, ...over } as never), NOW)).credential,
    stored: () => {
      const parsed = parseMandateStore(world.fs.text(`${STORE}/${MANDATES_FILE}`) ?? serializeMandateStore([]));
      return parsed.ok ? parsed.credentials : ['<unreadable>'];
    },
  };
}

const withInput = (s: Setup, stdin: string): CommandDeps => ({ ...s.deps, stdin: { chunks: async function* () { yield new TextEncoder().encode(stdin); } } });

describe('ttt-pay mandate receive', () => {
  it('posts the offer, shows the QR and the text, polls with the pairing code, checks, stores and prints the summary', async () => {
    const s = await setup();
    const credential = await s.issue({ maxAmountPerPayment: 50_000, maxAmountPerDay: 200_000 });
    s.relay.deliver(credential, 3);
    const code = await runMandateReceive({ ...s.deps, renderQr: async (text) => `[QR of ${text.length} chars]` });
    expect(code).toBe(0);
    const [post, ...polls] = s.relay.requests;
    expect(post).toMatchObject({ method: 'POST', url: `${RELAY}/v1/bindings` });
    const posted = JSON.parse(post?.body ?? '{}') as { agentDid: string; pairingCode: string };
    expect(posted.agentDid).toBe(s.world.agent.did);
    expect(posted.pairingCode).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(polls).toHaveLength(3);
    for (const poll of polls) {
      expect(poll.url).toBe(`${RELAY}/v1/bindings/${challengeIdOf(7)}/credential`);
      expect(poll.headers['x-pairing-code']).toBe(posted.pairingCode);
    }
    expect(polls.map((p) => p.at - (post?.at ?? 0))).toEqual([0, 2000, 4000]);
    const text = s.out.stdout.join('');
    const offer = `trickortrust://mandate?v=1&did=${encodeURIComponent(s.world.agent.did)}&relay=${encodeURIComponent(RELAY)}&id=${challengeIdOf(7)}&payer=${s.payer}`;
    expect(text).toContain(`\n${offer}\n`);
    expect(text).toContain('[QR of ');
    expect(text).toContain('Mandate stored.');
    expect(text).toContain('Seller: https://shop.example\nPer payment: 0.05 USDC\nPer day: 0.2 USDC\n');
    expect(text).toContain(`Payer: ${s.payer}\nExpires: ${new Date((NOW + DAY_MS) ).toISOString()}`);
    expect(text).not.toContain(posted.pairingCode);
    expect(s.stored()).toEqual([credential]);
    expect(s.out.stderr).toEqual([]);
  });

  it('still shows the text when no QR code can be drawn', async () => {
    const s = await setup();
    s.relay.deliver(await s.issue());
    expect(await runMandateReceive({ ...s.deps, renderQr: async () => { throw new Error('no'); } })).toBe(0);
    expect(s.out.stdout.join('')).toContain('trickortrust://mandate?v=1&');
  });

  it('ignores an invalid TTT_SHOP_ORIGIN (Requirement 2.14)', async () => {
    const s = await setup({ env: { TTT_SHOP_ORIGIN: 'not a url' } });
    s.relay.deliver(await s.issue());
    expect(await runMandateReceive({ ...s.deps, renderQr: async () => '[QR]' })).toBe(0);
    expect(s.out.stderr.join('')).toBe('');
    expect(s.stored()).toHaveLength(1);
  });

  it('gives up after 300 seconds, stores nothing and exits 1', async () => {
    const s = await setup();
    expect(await runMandateReceive(s.deps)).toBe(1);
    expect(s.out.stderr.join('')).toContain('no mandate arrived in time');
    const [post] = s.relay.requests;
    expect(s.deps.clock.now() - (post?.at ?? 0)).toBe(300_000);
    expect(s.relay.requests.length).toBe(1 + 150);
    expect(s.stored()).toEqual([]);
  });

  it.each([
    ['issuer', async (s: Setup) => (await mandateFor(s.world.attacker, s.world.agent.did, paymentLimits({ payerAddress: s.payer }), NOW)).credential],
    ['payer', (s: Setup) => s.issue({ payerAddress: `0x${'3'.repeat(40)}` })],
    ['subject', async (s: Setup) => (await mandateFor(s.world.owner, s.world.attacker.did, paymentLimits({ payerAddress: s.payer }), NOW)).credential],
    ['expiry', (s: Setup) => s.issue({ notAfter: NOW + 1000 })],
    ['action', async (s: Setup) => (await mandateFor(s.world.owner, s.world.agent.did, { action: 'book.meeting', counterparty: 'clinic', maxDurationMinutes: 30, notBefore: NOW - DAY_MS, notAfter: NOW + DAY_MS }, NOW)).credential],
  ])('a failed %s check prints its name, stores nothing and shows no credential', async (check, make) => {
    const s = await setup();
    const credential = await make(s);
    if (check === 'expiry') (s.deps.clock as VirtualClock).set(NOW + 5000);
    s.relay.deliver(credential);
    expect(await runMandateReceive(s.deps)).toBe(1);
    expect(s.out.stderr.join('')).toContain(`Mandate refused: the "${check}" check failed (${CHECK_MESSAGES[check as keyof typeof CHECK_MESSAGES]}). Nothing was stored.`);
    expect(s.out.all()).not.toContain(credential.slice(0, 24));
    expect(s.stored()).toEqual([]);
  });

  it('refuses a revoked mandate (the revocation list is read)', async () => {
    const list = '/rev/list.json';
    const s = await setup({ env: { TTT_GUARD_REVOCATIONS: list } });
    const issued = await mandateFor(s.world.owner, s.world.agent.did, paymentLimits({ payerAddress: s.payer }), NOW);
    const revoked = revoke(emptyRevocationList(), issued.id);
    if (!revoked.ok) throw new Error('revoke failed');
    s.world.fs.seed(list, serializeRevocationList(revoked.value));
    s.relay.deliver(issued.credential);
    expect(await runMandateReceive(s.deps)).toBe(1);
    expect(s.out.stderr.join('')).toContain('"revoked" check failed');
    expect(s.stored()).toEqual([]);
  });

  it('fails closed on an unreadable revocation list before any network call', async () => {
    const s = await setup({ env: { TTT_GUARD_REVOCATIONS: '/rev/missing.json' } });
    s.relay.deliver(await s.issue());
    expect(await runMandateReceive(s.deps)).toBe(1);
    expect(s.out.stderr.join('')).toContain('revocation_unreadable');
    expect(s.relay.requests).toEqual([]);
    expect(s.stored()).toEqual([]);
  });

  it('refuses before any network call without a Pay_Key or a binding', async () => {
    for (const options of [{ payKey: false }, { bound: false }]) {
      const s = await setup(options);
      expect(await runMandateReceive(s.deps)).toBe(1);
      expect(s.relay.requests).toEqual([]);
    }
    const noKey = await setup({ payKey: false });
    await runMandateReceive(noKey.deps);
    expect(noKey.out.stderr.join('')).toContain('Run "ttt-pay keygen" first.');
  });

  it('checks the Relay origin before any network call', async () => {
    const none = await setup({ env: { TTT_RELAY_ORIGIN: '' } });
    expect(await runMandateReceive(none.deps)).toBe(1);
    expect(none.relay.requests).toEqual([]);
    const bad = await setup();
    expect(await runMandateReceive(bad.deps, { relayOrigin: 'http://evil.example' })).toBe(1);
    expect(bad.out.stderr.join('')).toContain('Relay origin is not valid');
    expect(bad.relay.requests).toEqual([]);
  });

  it('exits 1 when the Relay does not accept the offer', async () => {
    const s = await setup();
    s.relay.postStatus = 500;
    expect(await runMandateReceive(s.deps)).toBe(1);
    expect(s.out.stderr.join('')).toContain('could not be posted');
    expect(s.relay.requests).toHaveLength(1);
  });

  it('refuses when the store is full', async () => {
    const s = await setup();
    const many = await Promise.all(Array.from({ length: MAX_MANDATES }, (_, i) => s.issue({ maxAmountPerPayment: 1000 + i })));
    s.world.fs.seed(`${STORE}/${MANDATES_FILE}`, serializeMandateStore(many));
    s.relay.deliver(await s.issue({ maxAmountPerPayment: 5 }));
    expect(await runMandateReceive(s.deps)).toBe(1);
    expect(s.out.stderr.join('')).toContain('mandate store is full');
    expect(s.stored()).toEqual(many);
  });
});

describe('ttt-pay mandate import', () => {
  it('imports from a file', async () => {
    const s = await setup();
    const credential = await s.issue();
    s.world.fs.seed('/tmp/mandate.txt', `${credential}\n`);
    expect(await runMandateImport(s.deps, '/tmp/mandate.txt')).toBe(0);
    expect(s.stored()).toEqual([credential]);
    expect(s.out.stdout.join('')).toContain('Mandate stored.\nSeller: https://shop.example');
    expect(s.out.all()).not.toContain(credential.slice(0, 24));
  });

  it('imports from standard input with "-", and the same credential twice is stored once', async () => {
    const s = await setup();
    const credential = await s.issue();
    expect(await runMandateImport(withInput(s, `  ${credential}\r\n`), '-')).toBe(0);
    expect(await runMandateImport(withInput(s, credential), '-')).toBe(0);
    expect(s.stored()).toEqual([credential]);
    expect(s.out.stdout.join('')).toContain('already stored');
  });

  it('applies the same checks and names the failed one', async () => {
    const s = await setup();
    const credential = (await mandateFor(s.world.attacker, s.world.agent.did, paymentLimits({ payerAddress: s.payer }), NOW)).credential;
    expect(await runMandateImport(withInput(s, credential), '-')).toBe(1);
    expect(s.out.stderr.join('')).toContain('"issuer" check failed');
    expect(s.out.all()).not.toContain(credential.slice(0, 24));
    expect(s.stored()).toEqual([]);
  });

  it('a missing file says so without the path', async () => {
    const s = await setup();
    expect(await runMandateImport(s.deps, '/secret/place/m.txt')).toBe(1);
    expect(s.out.stderr.join('')).toBe('Error: the mandate input cannot be read. Nothing was stored.\n');
  });

  it('an over-long input is refused as a format failure', async () => {
    const s = await setup();
    expect(await runMandateImport(withInput(s, 'a'.repeat(9000)), '-')).toBe(1);
    expect(s.out.stderr.join('')).toContain('"format" check failed');
    expect(s.out.all()).not.toContain('aaaaaaaa');
  });

  it('refuses without a Pay_Key', async () => {
    const s = await setup({ payKey: false });
    expect(await runMandateImport(withInput(s, await s.issue()), '-')).toBe(1);
    expect(s.out.stderr.join('')).toContain('Run "ttt-pay keygen" first.');
  });

  it('Feature: agent-payments, Property 20: any input stores nothing valid and is never echoed', async () => {
    const s = await setup();
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 8, maxLength: 200 }), async (input) => {
        s.out.stdout.length = 0;
        s.out.stderr.length = 0;
        const code = await runMandateImport(withInput(s, input), '-');
        expect(code).toBe(1);
        expect(s.stored()).toEqual([]);
        const shown = s.out.all();
        const trimmed = input.trim();
        if (trimmed.length >= 8) expect(shown).not.toContain(trimmed);
      }),
      { numRuns: 100 },
    );
  });
});
