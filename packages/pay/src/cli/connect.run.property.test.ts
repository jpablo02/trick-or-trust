// Feature: one-qr-connect, Properties 9, 10 and 23 (the pairing run of `ttt-pay connect`).
// Real Seal credentials, the memory file system, the virtual clock and a fake Relay that checks the pairing code header.
// The Relay counts every poll with its virtual time, so the 2 s interval and the single 300 s deadline are observable.
import { randomBytes } from 'node:crypto';
import { BINDING_FILE, NetworkError, STORE_FORMAT_VERSION, type Network } from '@trick-or-trust/guard';
import { isOfferId } from '@trick-or-trust/guard/wire';
import fc from 'fast-check';
import { generatePrivateKey } from 'viem/accounts';
import { beforeAll, describe, expect, it } from 'vitest';

import { addressOf, PAY_KEY_FILE, payKeyV1, printPayKeyFile } from '../pay-key.js';
import { MANDATES_FILE, parseMandateStore } from '../mandate-store.js';
import { createCommandWorld } from '../testing/cli-world.js';
import { DAY_MS, NOW, paymentLimits } from '../testing/arbitraries.js';
import { bindingFor, makeKey, mandateFor, type TestKey } from '../testing/credentials.js';
import { containsSecret, captureOutput } from '../testing/secret-scan.js';
import { CONNECT_MESSAGES, CONNECT_POLL_INTERVAL_MS, CONNECT_TIMEOUT_MS, runConnect, type ConnectDeps, type ConnectOptions } from './connect.js';

const RUNS = 100;
const GUARD_VERIFY_TIMEOUT_MS = 5000;
const STORE = '/store';
const RELAY = 'https://relay.example';
const SHOP = 'https://shop.example';
const BINDING_PATH = `${STORE}/${BINDING_FILE}`;
const MANDATES_PATH = `${STORE}/${MANDATES_FILE}`;
const RETRY = 'ttt-pay mandate receive';
const offerId = (n: number): string => String(n).padStart(43, 'A');

let agent: TestKey;
let owner: TestKey;
let attacker: TestKey;
let other: TestKey;
let payKey: `0x${string}`;
let payKeyText: string;
let payer: string;
const bindings: Record<'valid' | 'signature' | 'expired' | 'subject' | 'wrongIssuer', string> = {} as never;
const mandates: Record<'valid' | 'issuer' | 'payer' | 'subject' | 'expired' | 'action', string> = {} as never;

function tamperSignature(credential: string): string {
  const parts = credential.split('~');
  const segments = (parts[0] as string).split('.');
  const signature = segments[2] as string;
  segments[2] = `${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
  parts[0] = segments.join('.');
  return parts.join('~');
}

beforeAll(async () => {
  [agent, owner, attacker, other] = await Promise.all([makeKey(), makeKey(), makeKey(), makeKey()]);
  payKey = generatePrivateKey();
  payer = addressOf(payKey);
  payKeyText = printPayKeyFile(payKeyV1(payKey));
  const good = (await bindingFor(owner, agent.did, NOW)).credential;
  bindings.valid = good;
  bindings.signature = tamperSignature(good);
  bindings.expired = (await bindingFor(owner, agent.did, NOW - 2 * DAY_MS)).credential;
  bindings.subject = (await bindingFor(owner, other.did, NOW)).credential;
  bindings.wrongIssuer = (await bindingFor(attacker, agent.did, NOW)).credential;
  const limits = paymentLimits({ payerAddress: payer, counterparty: SHOP });
  mandates.valid = (await mandateFor(owner, agent.did, limits, NOW)).credential;
  mandates.issuer = (await mandateFor(attacker, agent.did, limits, NOW)).credential;
  mandates.payer = (await mandateFor(owner, agent.did, { ...limits, payerAddress: `0x${'3'.repeat(40)}` }, NOW)).credential;
  mandates.subject = (await mandateFor(owner, other.did, limits, NOW)).credential;
  mandates.expired = (await mandateFor(owner, agent.did, { ...limits, notBefore: NOW - 3 * DAY_MS, notAfter: NOW - DAY_MS }, NOW - 2 * DAY_MS)).credential;
  mandates.action = (await mandateFor(owner, agent.did, { action: 'book.meeting', counterparty: 'clinic', maxDurationMinutes: 30, notBefore: NOW - DAY_MS, notAfter: NOW + DAY_MS }, NOW)).credential;
});

// ---- scenarios ----

type BindingVariant = 'signature' | 'expired' | 'subject' | 'wrongIssuer' | 'garbage';
type MandateVariant = 'issuer' | 'payer' | 'subject' | 'expired' | 'action' | 'garbage';
type Confirm = { how: 'answer'; text: string } | { how: 'timeout' } | { how: 'no-tty' };

type Scenario =
  | { kind: 'success'; pinned: boolean; bindingAfter: number; mandateAfter: number }
  | { kind: 'post-fail'; which: 0 | 1 }
  | { kind: 'binding-timeout'; pinned: boolean }
  | { kind: 'binding-bad'; variant: BindingVariant; pinned: boolean; garbage: string }
  | { kind: 'not-confirmed'; confirm: Confirm }
  | { kind: 'write-fail' }
  | { kind: 'mandate-timeout'; pinned: boolean }
  | { kind: 'mandate-bad'; variant: MandateVariant; pinned: boolean; garbage: string };

const garbageText = fc.stringMatching(/^[A-Za-z0-9_.~-]{1,120}$/);
const credentialLike = fc.stringMatching(/^[A-Za-z0-9_-]{40,80}$/);

const bindingBad = fc
  .record({ variant: fc.constantFrom<BindingVariant>('signature', 'expired', 'subject', 'wrongIssuer', 'garbage'), pinned: fc.boolean(), garbage: garbageText })
  .map<Scenario>((s) => ({ kind: 'binding-bad', ...s, pinned: s.variant === 'wrongIssuer' ? true : s.pinned }));

const notConfirmed = fc
  .oneof(
    fc.string().filter((t) => !/^[yY]$/.test(t.trim())).map<Confirm>((text) => ({ how: 'answer', text })),
    fc.constant<Confirm>({ how: 'timeout' }),
    fc.constant<Confirm>({ how: 'no-tty' }),
  )
  .map<Scenario>((confirm) => ({ kind: 'not-confirmed', confirm }));

const allScenarios: fc.Arbitrary<Scenario> = fc.oneof(
  fc.record({ pinned: fc.boolean(), bindingAfter: fc.integer({ min: 0, max: 100 }), mandateAfter: fc.integer({ min: 0, max: 5 }) }).map<Scenario>((s) => ({ kind: 'success', ...s })),
  fc.constantFrom<0 | 1>(0, 1).map<Scenario>((which) => ({ kind: 'post-fail', which })),
  fc.boolean().map<Scenario>((pinned) => ({ kind: 'binding-timeout', pinned })),
  bindingBad,
  notConfirmed,
  fc.constant<Scenario>({ kind: 'write-fail' }),
  fc.boolean().map<Scenario>((pinned) => ({ kind: 'mandate-timeout', pinned })),
  fc
    .record({ variant: fc.constantFrom<MandateVariant>('issuer', 'payer', 'subject', 'expired', 'action', 'garbage'), pinned: fc.boolean(), garbage: garbageText })
    .map<Scenario>((s) => ({ kind: 'mandate-bad', ...s })),
);

function bindingTextOf(s: Scenario): string | undefined {
  switch (s.kind) {
    case 'binding-timeout':
    case 'post-fail':
      return undefined;
    case 'binding-bad':
      return s.variant === 'garbage' ? s.garbage : bindings[s.variant];
    default:
      return bindings.valid;
  }
}

function mandateTextOf(s: Scenario): string | undefined {
  switch (s.kind) {
    case 'success':
      return mandates.valid;
    case 'mandate-bad':
      return s.variant === 'garbage' ? s.garbage : mandates[s.variant];
    default:
      return undefined;
  }
}

interface Expected {
  readonly code: 0 | 1;
  readonly binding: boolean;
  readonly mandate: boolean;
  readonly stderr: readonly string[];
}

function expectedOf(s: Scenario): Expected {
  switch (s.kind) {
    case 'success':
      return { code: 0, binding: true, mandate: true, stderr: [] };
    case 'post-fail':
      return { code: 1, binding: false, mandate: false, stderr: [CONNECT_MESSAGES.offerFailed] };
    case 'binding-timeout':
      return { code: 1, binding: false, mandate: false, stderr: [CONNECT_MESSAGES.timedOut] };
    case 'binding-bad': {
      const text =
        s.variant === 'subject' ? CONNECT_MESSAGES.subjectMismatch : s.variant === 'wrongIssuer' ? CONNECT_MESSAGES.ownerMismatch : 'the binding credential was rejected';
      return { code: 1, binding: false, mandate: false, stderr: [text] };
    }
    case 'not-confirmed': {
      const text = s.confirm.how === 'no-tty' ? CONNECT_MESSAGES.needOwnerFlag : CONNECT_MESSAGES.notConfirmed;
      return { code: 1, binding: false, mandate: false, stderr: [text] };
    }
    case 'write-fail':
      return { code: 1, binding: false, mandate: false, stderr: [CONNECT_MESSAGES.storeFailed] };
    case 'mandate-timeout':
      return { code: 1, binding: true, mandate: false, stderr: [CONNECT_MESSAGES.limitsMissing, RETRY] };
    case 'mandate-bad':
      return { code: 1, binding: true, mandate: false, stderr: [CONNECT_MESSAGES.limitsRefused, RETRY] };
  }
}

// ---- the fake Relay ----

type Chaos = { kind: 'ok' } | { kind: 'throw' } | { kind: 'status'; status: number; body: string };

interface Offer {
  readonly id: string;
  readonly code: string;
  readonly credential: string | undefined;
  readonly after: number;
  polls: number;
  readonly times: number[];
}

interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly captured: string;
  readonly fs: ReturnType<typeof createCommandWorld>['fs'];
  readonly postedAt: number | undefined;
  readonly offers: Offer[];
  readonly codes: string[];
  readonly gets: string[];
  readonly clockEnd: number;
}

async function execute(s: Scenario, options: { realRandom?: boolean; chaos?: readonly Chaos[] } = {}): Promise<RunResult> {
  const env: Record<string, string> = { TTT_AGENT_STORE: STORE, TTT_RELAY_ORIGIN: RELAY, TTT_SHOP_ORIGIN: SHOP };
  const offers: Offer[] = [];
  const codes: string[] = [];
  const gets: string[] = [];
  let postedAt: number | undefined;
  let requests = 0;
  const holder: { now: () => number } = { now: () => 0 };
  const bindingText = bindingTextOf(s);
  const mandateText = mandateTextOf(s);
  const bindingAfter = s.kind === 'success' ? s.bindingAfter : 0;
  const mandateAfter = s.kind === 'success' ? s.mandateAfter : 0;

  const relay = async (req: Parameters<Network['request']>[0]): ReturnType<Network['request']> => {
    if (req.method === 'POST') {
      const posted = JSON.parse(req.body ?? '{}') as { pairingCode?: string };
      const code = String(posted.pairingCode);
      codes.push(code);
      const index = offers.length;
      if (s.kind === 'post-fail' && s.which === index) return { status: 500, body: '', headers: {} };
      postedAt ??= holder.now();
      const credential = index === 0 ? bindingText : mandateText;
      offers.push({ id: offerId(index), code, credential, after: index === 0 ? bindingAfter : mandateAfter, polls: 0, times: [] });
      return { status: 201, body: JSON.stringify({ id: offerId(index) }), headers: {} };
    }
    gets.push(req.url);
    const offer = offers.find((o) => req.url === `${RELAY}/v1/bindings/${o.id}/credential`);
    if (offer === undefined || req.headers?.['x-pairing-code'] !== offer.code) return { status: 404, body: '', headers: {} };
    offer.times.push(holder.now());
    offer.polls += 1;
    if (offer.credential !== undefined && offer.polls > offer.after) return { status: 200, body: JSON.stringify({ credential: offer.credential }), headers: {} };
    return { status: 204, body: '', headers: {} };
  };

  const net: Network = {
    async request(req) {
      if (!req.url.startsWith(RELAY)) throw new NetworkError('connect');
      const chaos = options.chaos;
      const behaviour: Chaos = chaos === undefined || chaos.length === 0 ? { kind: 'ok' } : (chaos[requests % chaos.length] as Chaos);
      requests += 1;
      if (behaviour.kind === 'ok') return relay(req);
      if (req.method === 'POST') {
        // The code still left the machine, so the Relay "saw" it even when it answered with junk.
        codes.push(String((JSON.parse(req.body ?? '{}') as { pairingCode?: string }).pairingCode));
      }
      if (behaviour.kind === 'throw') throw new NetworkError('connect');
      return { status: behaviour.status, body: behaviour.body, headers: {} };
    },
  };

  const world = createCommandWorld({ env, net });
  holder.now = world.clock.now;
  world.fs.seed(`${STORE}/agent-key.json`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }));
  world.fs.seed(`${STORE}/${PAY_KEY_FILE}`, payKeyText);
  if (s.kind === 'write-fail') world.fs.failWhen((op, path) => op === 'write' && path === BINDING_PATH);

  const pinned = 'pinned' in s ? s.pinned : s.kind === 'write-fail' ? true : s.kind === 'not-confirmed' ? false : false;
  const connectOptions: ConnectOptions = pinned ? { owner: owner.did } : {};
  const tty: ConnectDeps['tty'] = (() => {
    if (s.kind === 'not-confirmed') {
      const c = s.confirm;
      if (c.how === 'no-tty') return { isInteractive: () => false, readLine: async () => undefined };
      if (c.how === 'answer') return { isInteractive: () => true, readLine: async () => c.text };
      return {
        isInteractive: () => true,
        readLine: (_prompt, signal) =>
          new Promise((resolve) => {
            if (signal.aborted) resolve(undefined);
            else signal.addEventListener('abort', () => resolve(undefined), { once: true });
          }),
      };
    }
    return { isInteractive: () => !pinned, readLine: async () => 'y' };
  })();
  // The Guard's `loadBinding` races real crypto against a 5 s timeout. A virtual sleep ends at once and would win that race,
  // so this one waits until it is aborted. Every other sleep (poll ticks, the confirmation timeout) is the virtual one.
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
    ...(options.realRandom === true ? { random: (bytes: number) => new Uint8Array(randomBytes(bytes)) } : {}),
    tty,
  };
  let code = 0;
  const captured = await captureOutput(async () => {
    code = await runConnect(deps, connectOptions);
  });
  return {
    code,
    stdout: world.collected.stdout.join(''),
    stderr: world.collected.stderr.join(''),
    captured,
    fs: world.fs,
    postedAt,
    offers,
    codes,
    gets,
    clockEnd: world.clock.now(),
  };
}

const bindingStored = (r: RunResult): string | undefined => r.fs.text(BINDING_PATH);
const storedMandates = (r: RunResult): string[] => {
  const text = r.fs.text(MANDATES_PATH);
  if (text === undefined) return [];
  const parsed = parseMandateStore(text);
  return parsed.ok ? [...parsed.credentials] : [];
};

// ---- Property 9 ----

describe('Feature: one-qr-connect, Property 9: Only a verified, matching binding is ever stored', () => {
  /** Every binding that must not be stored: bad signature, subject, expiry, structure, other issuer under --owner, not confirmed. */
  const rejectedScenarios = fc.oneof(bindingBad, notConfirmed);

  it('never writes binding.json, never polls for or accepts the mandate, and exits 1 naming the failed check', async () => {
    await fc.assert(
      fc.asyncProperty(rejectedScenarios, async (s) => {
        const r = await execute(s);
        const expected = expectedOf(s);
        expect(r.code).toBe(1);
        for (const text of expected.stderr) expect(r.stderr).toContain(text);
        expect(bindingStored(r)).toBeUndefined();
        expect(r.fs.log.filter((entry) => entry.includes(BINDING_FILE))).toEqual([]);
        // The mandate offer is never accepted: no poll for it and no mandate store.
        const mandateOffer = r.offers[1];
        expect(mandateOffer?.polls).toBe(0);
        expect(storedMandates(r)).toEqual([]);
        expect(r.fs.files.has(MANDATES_PATH)).toBe(false);
        expect(r.stdout).not.toContain(CONNECT_MESSAGES.connected);
      }),
      { numRuns: RUNS * 2 },
    );
  });

  it('stores exactly the delivered credential when it is valid and matches (pinned Owner or typed y)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), async (pinned) => {
        const r = await execute({ kind: 'mandate-timeout', pinned });
        const file = JSON.parse(bindingStored(r) ?? 'null') as { v: number; credential: string } | null;
        expect(file).toEqual({ v: STORE_FORMAT_VERSION, credential: bindings.valid });
      }),
      { numRuns: RUNS },
    );
  });
});

// ---- Property 10 ----

describe('Feature: one-qr-connect, Property 10: Connect exits 0 iff both credentials are stored, otherwise leaves exactly the documented artifacts', () => {
  it('exit code, stored artifacts, retry message and poll timing match the outcome', async () => {
    await fc.assert(
      fc.asyncProperty(allScenarios, async (s) => {
        const r = await execute(s);
        const expected = expectedOf(s);
        const hasBinding = bindingStored(r) !== undefined;
        const mandate = storedMandates(r);
        const hasMandate = mandate.length > 0;

        // Exit 0 if and only if both credentials are stored.
        expect(r.code === 0).toBe(hasBinding && hasMandate);
        expect(r.code).toBe(expected.code);
        expect(hasBinding).toBe(expected.binding);
        expect(hasMandate).toBe(expected.mandate);
        for (const text of expected.stderr) expect(r.stderr).toContain(text);
        if (hasBinding) expect(JSON.parse(bindingStored(r) as string)).toEqual({ v: STORE_FORMAT_VERSION, credential: bindings.valid });
        if (hasMandate) expect(mandate).toEqual([mandates.valid]);
        if (r.code === 0) {
          expect(r.stdout).toContain(CONNECT_MESSAGES.connected);
          expect(r.stderr).not.toContain(RETRY);
        }
        // Nothing but the binding file and the mandate store is ever written to the agent store besides the seeded keys.
        const written = r.fs.log.filter((e) => e.startsWith('write ')).map((e) => e.slice(6));
        for (const path of written) expect([BINDING_PATH, MANDATES_PATH]).toContain(path);

        // Timing: the polls start at the post time, tick every 2 s and share one 300 s deadline.
        if (r.postedAt === undefined) {
          expect(r.gets).toEqual([]);
          return;
        }
        const deadline = r.postedAt + CONNECT_TIMEOUT_MS;
        for (const offer of r.offers) {
          offer.times.forEach((t, i) => {
            expect(t).toBeLessThan(deadline);
            if (i > 0) expect(t - (offer.times[i - 1] as number)).toBe(CONNECT_POLL_INTERVAL_MS);
          });
        }
        const [bindingOffer, mandateOffer] = r.offers;
        if (s.kind === 'post-fail') {
          expect(r.gets).toEqual([]);
        } else if (bindingOffer !== undefined && bindingOffer.times.length > 0) {
          expect(bindingOffer.times[0]).toBe(r.postedAt);
        }
        if (s.kind === 'binding-timeout') {
          expect(bindingOffer?.polls).toBe(CONNECT_TIMEOUT_MS / CONNECT_POLL_INTERVAL_MS);
          expect(r.clockEnd).toBe(deadline);
        }
        if (s.kind === 'mandate-timeout' && mandateOffer !== undefined) {
          const last = mandateOffer.times[mandateOffer.times.length - 1] as number;
          expect(mandateOffer.polls).toBeGreaterThan(0);
          // The deadline was not reset: the mandate poll ended exactly at the binding poll's deadline.
          expect(last).toBeLessThan(deadline);
          expect(deadline - last).toBeLessThanOrEqual(CONNECT_POLL_INTERVAL_MS);
          expect(r.clockEnd).toBe(deadline);
          // The first mandate poll came after the binding was stored, never before the binding poll ended.
          const bindingLast = bindingOffer?.times[bindingOffer.times.length - 1] as number;
          expect(mandateOffer.times[0] as number).toBeGreaterThanOrEqual(bindingLast);
        }
      }),
      { numRuns: RUNS * 2 },
    );
  });

  it('a late binding leaves the mandate poll only the time that remains of the same deadline', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100, max: 148 }), async (after) => {
        const s: Scenario = { kind: 'success', pinned: true, bindingAfter: after, mandateAfter: 1000 };
        const r = await execute(s);
        // The mandate is never delivered because `mandateAfter` is out of reach; the run ends at the shared deadline.
        const deadline = (r.postedAt as number) + CONNECT_TIMEOUT_MS;
        expect(r.code).toBe(1);
        expect(r.stderr).toContain(RETRY);
        expect(bindingStored(r)).toBeDefined();
        const mandateOffer = r.offers[1] as Offer;
        expect(mandateOffer.times.every((t) => t < deadline)).toBe(true);
        expect(mandateOffer.polls).toBeLessThanOrEqual(CONNECT_TIMEOUT_MS / CONNECT_POLL_INTERVAL_MS - after);
        expect(r.clockEnd).toBe(deadline);
      }),
      { numRuns: RUNS },
    );
  });
});

// ---- Property 23 (Pay half) ----

describe('Feature: one-qr-connect, Property 23: No secret ever appears in Connect output (Pay half, real random pairing codes)', () => {
  const credentialSegments = (credential: string): string[] => credential.split(/[~.]/).filter((part) => part.length >= 16);

  function leaks(r: RunResult, extraCredentials: readonly string[]): string[] {
    const output = `${r.stdout}\n${r.stderr}\n${r.captured}`;
    const lower = output.toLowerCase();
    const found: string[] = [];
    if (r.codes.length === 0) found.push('no pairing code was generated');
    for (const code of r.codes) {
      const raw = Buffer.from(code, 'base64url');
      const forms = [code, raw.toString('hex'), raw.toString('base64'), raw.toString('base64').replace(/=+$/, ''), raw.toString('base64url')];
      for (const form of forms) if (output.includes(form) || lower.includes(form.toLowerCase())) found.push(`pairing code as ${form.length} chars`);
    }
    const credentials = [...Object.values(bindings), ...Object.values(mandates), ...extraCredentials];
    for (const credential of credentials) {
      if (credential.length >= 16 && output.includes(credential)) found.push('a credential');
      for (const part of credentialSegments(credential)) if (output.includes(part)) found.push('a credential segment');
    }
    for (const key of [agent, owner, attacker, other]) if (output.includes(key.privateJwk.d)) found.push('a private key');
    if (containsSecret(output, payKey)) found.push('the payer private key');
    return found;
  }

  it('success and every failure branch print no pairing code, credential or private key', async () => {
    await fc.assert(
      fc.asyncProperty(allScenarios, async (s) => {
        const r = await execute(s, { realRandom: true });
        expect(r.code).toBe(expectedOf(s).code);
        // Binding, mandate and (wallet-push) push offer: a failed post stops the connect, except the push post.
        expect(r.codes).toHaveLength(s.kind === 'post-fail' && s.which === 0 ? 1 : s.kind === 'post-fail' && s.which === 1 ? 2 : 3);
        expect(new Set(r.codes).size).toBe(r.codes.length);
        const extra = [bindingTextOf(s), mandateTextOf(s)].filter((t): t is string => t !== undefined && t.length >= 16);
        expect(leaks(r, extra)).toEqual([]);
      }),
      { numRuns: RUNS * 2 },
    );
  });

  const chaos: fc.Arbitrary<Chaos> = fc.oneof(
    fc.constant<Chaos>({ kind: 'ok' }),
    fc.constant<Chaos>({ kind: 'throw' }),
    fc.record({ status: fc.constantFrom(200, 201, 204, 400, 403, 404, 429, 500, 503), body: fc.string({ maxLength: 120 }) }).map<Chaos>((c) => ({ kind: 'status', ...c })),
    credentialLike.map<Chaos>((c) => ({ kind: 'status', status: 200, body: JSON.stringify({ credential: c }) })),
    credentialLike.map<Chaos>((c) => ({ kind: 'status', status: 201, body: JSON.stringify({ id: c }) })),
  );

  it('a Relay-chosen 43-character offer id is public, not a secret (fixed counterexample)', async () => {
    const id = 'Zq3_x-0123456789abcdefghijklmnopqrstuvwxy'.slice(0, 43).padEnd(43, 'Q');
    expect(isOfferId(id)).toBe(true);
    const r = await execute({ kind: 'binding-timeout', pinned: false }, { realRandom: true, chaos: [{ kind: 'status', status: 201, body: JSON.stringify({ id }) }] });
    expect(r.stdout).toContain(id);
    expect(leaks(r, []).filter((f) => f !== 'no pairing code was generated')).toEqual([]);
    // The same text as a credential from a poll is still a secret.
    expect(leaks({ ...r, stdout: `${r.stdout}\n${id}` }, [id])).toContain('a credential');
  });

  it('arbitrary malformed Relay responses leak nothing either', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(chaos, { minLength: 1, maxLength: 6 }),
        fc.constantFrom<Scenario>({ kind: 'success', pinned: true, bindingAfter: 0, mandateAfter: 0 }, { kind: 'success', pinned: false, bindingAfter: 3, mandateAfter: 1 }, { kind: 'binding-timeout', pinned: false }),
        async (behaviours, s) => {
          const r = await execute(s, { realRandom: true, chaos: behaviours });
          const junk = behaviours.flatMap((b) => (b.kind === 'status' && b.body.startsWith('{') ? [b.body] : []));
          const junkValues = junk.flatMap((b) => {
            try {
              const parsed = JSON.parse(b) as { credential?: string; id?: string };
              // A Relay-chosen `id` that is a valid offer id is public by design: it travels in the Connect_Payload.
              // Only an id the code must reject stays in the secret set.
              const id = isOfferId(parsed.id) ? undefined : parsed.id;
              return [parsed.credential, id].filter((v): v is string => typeof v === 'string' && v.length >= 16);
            } catch {
              return [];
            }
          });
          // A malformed run may end in any exit code, but never 0 unless both credentials were stored.
          expect(r.code === 0).toBe(bindingStored(r) !== undefined && storedMandates(r).length > 0);
          const found = leaks(r, [...junkValues]).filter((f) => f !== 'no pairing code was generated');
          expect(found).toEqual([]);
        },
      ),
      { numRuns: RUNS },
    );
  });
});
