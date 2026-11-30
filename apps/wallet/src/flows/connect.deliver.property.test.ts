import * as fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DAY_MS, PAY_NOW, PAY_PAYER, PAY_RELAY, newAgentDid, paymentRig, validPaymentForm } from '../testing/payment-mandate.js';
import type { UnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import type { Grant, GrantPurpose, TakeResult } from '../unlock/grant-ledger.js';
import { deliverBinding } from './bind-agent.js';
import type { BindOffer } from './bind-agent.js';
import { deliverConnect } from './connect.js';
import type { ConnectOffer, DeliverConnectDeps, DeliverConnectResult } from './connect.js';
import type { PublishDeps } from './publish-revocations.js';

const RUNS = 100;
const BINDING_ID = 'A'.repeat(43);
const MANDATE_ID = 'B'.repeat(43);
const ALL_STEPS: GrantPurpose[] = ['proof', 'binding', 'challenge', 'mandate', 'revoke', 'revocation-list'];

afterEach(() => {
  vi.restoreAllMocks();
});

/** A ledger that records every successful take per step and can refuse one step. */
class RecordingLedger extends GrantLedger {
  readonly signed: Record<string, number> = {};
  failStep: GrantPurpose | undefined;
  failReason: 'expired' | 'consumed' | 'wrong_step' | 'unknown' = 'expired';
  override take(grant: Grant, step: GrantPurpose, now: number): TakeResult {
    if (this.failStep === step) return { ok: false, reason: this.failReason };
    const r = super.take(grant, step, now);
    if (r.ok) this.signed[step] = (this.signed[step] ?? 0) + 1;
    return r;
  }
}

type Failure =
  | 'success'
  | 'denied'
  | 'grant_expired'
  | 'grant_spent'
  | 'binding_sign'
  | 'binding_post_status'
  | 'binding_post_throw'
  | 'mandate_sign'
  | 'mandate_post_status'
  | 'mandate_post_throw'
  | 'publish';

const failureArb = fc.constantFrom<Failure>(
  'success',
  'denied',
  'grant_expired',
  'grant_spent',
  'binding_sign',
  'binding_post_status',
  'binding_post_throw',
  'mandate_sign',
  'mandate_post_status',
  'mandate_post_throw',
  'publish',
);
const reasonArb = fc.constantFrom<'expired' | 'consumed' | 'wrong_step' | 'unknown'>('expired', 'consumed', 'wrong_step', 'unknown');
const badStatusArb = fc.constantFrom(200, 201, 204, 302, 400, 403, 404, 409, 500, 503);

async function personAndOffer(store: Awaited<ReturnType<typeof paymentRig>>['store'], secrets?: { token: string }) {
  await store.replacePerson('https://registry.example', {
    id: 'p1',
    issuer: 'https://registry.example',
    name: 'Ada',
    expiresAt: PAY_NOW + 365 * DAY_MS,
    token: secrets?.token ?? 'not-a-real-token',
  });
  const offer: ConnectOffer = {
    agentDid: await newAgentDid(),
    relayOrigin: PAY_RELAY,
    bindingOfferId: BINDING_ID,
    mandateOfferId: MANDATE_ID,
    payerAddress: PAY_PAYER,
    proposedLimits: validPaymentForm(),
  };
  return offer;
}

/** A relay double that answers per offer id and records the posts and their bodies. */
function relayDouble(onBinding: number | 'throw', onMandate: number | 'throw', thrownMessage = 'network down') {
  const posted: string[] = [];
  const bodies: string[] = [];
  const fetchFn = (async (url: string, init?: { body?: string }) => {
    const id = url.split('/')[5] ?? '';
    posted.push(id);
    bodies.push(String(init?.body ?? ''));
    const s = id === BINDING_ID ? onBinding : onMandate;
    if (s === 'throw') throw new TypeError(thrownMessage);
    return new Response(null, { status: s });
  }) as unknown as typeof fetch;
  return { fetchFn, posted, bodies };
}

async function connectRig(failure: Failure, reason: 'expired' | 'consumed' | 'wrong_step' | 'unknown', withPublish: boolean, status: number) {
  const base = await paymentRig({ unlock: failure !== 'denied' });
  const ledger = new RecordingLedger();
  const grants: Grant[] = [];
  const requested: (readonly string[])[] = [];
  const gate: UnlockGate = {
    mode: async () => 'policy',
    request: async (steps) => {
      requested.push(steps);
      if (failure === 'denied') return { ok: false, reason: 'cancelled' } as const;
      const grant = ledger.mint(steps, failure === 'grant_expired' ? PAY_NOW - 61_000 : PAY_NOW);
      if (failure === 'grant_spent') ledger.release(grant);
      grants.push(grant);
      return { ok: true, grant } as const;
    },
  };
  if (failure === 'binding_sign') ledger.failStep = 'binding';
  if (failure === 'mandate_sign') ledger.failStep = 'mandate';
  ledger.failReason = reason;
  const offer = await personAndOffer(base.store);
  const relay = relayDouble(
    failure === 'binding_post_throw' ? 'throw' : failure === 'binding_post_status' ? status : 202,
    failure === 'mandate_post_throw' ? 'throw' : failure === 'mandate_post_status' ? status : 202,
  );
  const publish: PublishDeps | undefined =
    withPublish || failure === 'publish'
      ? {
          config: { registryOrigin: 'https://registry.example' },
          fetch: (async () => new Response(null, { status: 500 })) as unknown as typeof fetch,
          hosts: () => new Set(['https://registry.example']),
          gate,
          ledger,
          store: base.store,
          clock: base.clock,
        }
      : undefined;
  const deps: DeliverConnectDeps = {
    gate,
    ledger,
    store: base.store,
    clock: base.clock,
    fetch: relay.fetchFn,
    validityDays: 30,
    ...(publish !== undefined ? { publish } : {}),
  };
  return { base, ledger, grants, requested, offer, relay, deps };
}

describe('Feature: one-qr-connect, Property 17: The Connect_Grant is released exactly once, whatever fails', () => {
  it('ends every grant retired, signs each credential kind at most once, and never signs on a bad grant', async () => {
    await fc.assert(
      fc.asyncProperty(failureArb, reasonArb, fc.boolean(), badStatusArb, async (failure, reason, withPublish, status) => {
        const rig = await connectRig(failure, reason, withPublish, status);
        const r = await deliverConnect(rig.offer, validPaymentForm(), rig.deps);

        // One request, one grant, one passkey check.
        expect(rig.requested).toHaveLength(1);
        expect(rig.grants).toHaveLength(failure === 'denied' ? 0 : 1);

        // Each credential kind is signed at most once per grant (13.4).
        const signed = { ...rig.ledger.signed };
        for (const count of Object.values(signed)) expect(count).toBeLessThanOrEqual(1);

        // The grant ends retired: no step can be taken again (8.9, 8.11).
        for (const grant of rig.grants) {
          for (const step of ALL_STEPS) {
            expect(rig.ledger.take(grant, step, PAY_NOW).ok).toBe(false);
            expect(rig.ledger.take(grant, step, PAY_NOW - 61_000).ok).toBe(false);
          }
        }

        const okExpected = failure === 'success' || failure === 'publish';
        expect(r.ok).toBe(okExpected);

        // A denied, expired, spent or wrong-step grant never produces a signature (8.12).
        if (failure === 'denied' || failure === 'grant_expired' || failure === 'grant_spent') {
          expect(signed).toEqual({});
          expect(rig.relay.posted).toEqual([]);
        }
        // A binding failure signs and posts no mandate (9.1).
        if (['binding_sign', 'binding_post_status', 'binding_post_throw'].includes(failure)) {
          expect(signed.mandate ?? 0).toBe(0);
          expect(rig.relay.posted).not.toContain(MANDATE_ID);
          expect(await rig.base.store.listMandates()).toEqual([]);
        }
        if (failure === 'denied') expect(r).toMatchObject({ ok: false, error: { code: 'unlock_denied' } });
        if (okExpected) {
          expect(signed.binding).toBe(1);
          expect(signed.mandate).toBe(1);
          expect(rig.relay.posted).toEqual([BINDING_ID, MANDATE_ID]);
        }
      }),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: one-qr-connect, Property 18: Binding delivery failure is cleaned up only on the Connect path', () => {
  const failArb = fc.oneof(badStatusArb, fc.constant('throw' as const));

  it('Connect removes the stored binding only on a rejected status, and signs and posts no mandate', async () => {
    await fc.assert(
      fc.asyncProperty(failArb, async (fail) => {
        const base = await paymentRig();
        const offer = await personAndOffer(base.store);
        const ledger = new RecordingLedger();
        const gate: UnlockGate = {
          mode: async () => 'policy',
          request: async (steps) => ({ ok: true, grant: ledger.mint(steps, PAY_NOW) }),
        };
        const relay = relayDouble(fail, 202);
        const r = await deliverConnect(offer, validPaymentForm(), {
          gate,
          ledger,
          store: base.store,
          clock: base.clock,
          fetch: relay.fetchFn,
          validityDays: 30,
        });
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.bindingDelivered).toBe(false);
        expect(r.error.code).toBe(fail === 'throw' ? 'binding_unreachable' : 'binding_rejected');
        if (fail === 'throw') expect(await base.store.listBindings()).toHaveLength(1);
        else expect(await base.store.listBindings()).toEqual([]);
        expect(await base.store.listMandates()).toEqual([]);
        expect(relay.posted).toEqual([BINDING_ID]);
        expect(ledger.signed.mandate ?? 0).toBe(0);
      }),
      { numRuns: RUNS },
    );
  });

  it('contrast: the old deliverBinding path keeps the stored binding on the same failures', async () => {
    await fc.assert(
      fc.asyncProperty(failArb, async (fail) => {
        const base = await paymentRig();
        const offer = await personAndOffer(base.store);
        const bindOffer: BindOffer = {
          agentDid: offer.agentDid,
          relayOrigin: PAY_RELAY,
          offerId: BINDING_ID,
          ownerDid: base.did,
          validityDays: 30,
        };
        const relay = relayDouble(fail, 202);
        const r = await deliverBinding(bindOffer, {
          gate: base.gate,
          ledger: base.ledger,
          store: base.store,
          clock: base.clock,
          fetch: relay.fetchFn,
        });
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.error.code).toBe(fail === 'throw' ? 'relay_unreachable' : 'relay_rejected');
        expect(await base.store.listBindings()).toHaveLength(1);
      }),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: one-qr-connect, Property 22: A Connect-created mandate never outlives its Connect-created binding', () => {
  // **Validates: Requirements 10.7, 10.9, 10.10, 10.11, 13.11**
  it('mandate notAfter equals binding expiry = now + days, both from the one reading taken after the passkey check', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(7, 30, 90),
        fc.integer({ min: 0, max: 20_000 }),
        fc.integer({ min: 1, max: 50 }),
        async (days, offset, tick) => {
          const base = await paymentRig();
          const offer = await personAndOffer(base.store);
          // Each reading moves the clock on, so only one reading may feed the binding expiry.
          let t = PAY_NOW + offset;
          // Reading 1 is the early check; reading 2, taken after the gate, feeds every date.
          const start = t + tick;
          const clock = () => {
            const v = t;
            t += tick;
            return v;
          };
          const relay = relayDouble(202, 202);
          const r = await deliverConnect(offer, validPaymentForm(), {
            gate: base.gate,
            ledger: base.ledger,
            store: base.store,
            clock,
            fetch: relay.fetchFn,
            validityDays: days,
          });
          expect(r.ok).toBe(true);
          if (!r.ok) return;
          expect(r.binding.expiresAt).toBe(start + days * DAY_MS);
          expect(r.mandate.expiresAt).toBe(start + days * DAY_MS);
          expect(r.mandate.limits.notBefore).toBe(start);
          expect(r.mandate.expiresAt).toBeLessThanOrEqual(r.binding.expiresAt);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('a validity outside {7, 30, 90} signs nothing', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: -5, max: 200 }).filter((n) => ![7, 30, 90].includes(n)), async (days) => {
        const base = await paymentRig();
        const offer = await personAndOffer(base.store);
        const relay = relayDouble(202, 202);
        const r = await deliverConnect(offer, validPaymentForm(), {
          gate: base.gate,
          ledger: base.ledger,
          store: base.store,
          clock: base.clock,
          fetch: relay.fetchFn,
          validityDays: days,
        });
        expect(r.ok).toBe(false);
        expect(base.request).not.toHaveBeenCalled();
        expect(relay.posted).toEqual([]);
        expect(await base.store.listBindings()).toEqual([]);
      }),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: one-qr-connect, Property 23: No secret ever appears in Connect output (Wallet half)', () => {
  const b64 = (s: string) => Buffer.from(s, 'utf8');
  const variants = (s: string) => [s, b64(s).toString('hex'), b64(s).toString('base64'), b64(s).toString('base64url')];

  it('seeded secrets never reach console output, thrown messages or returned errors', async () => {
    const secretArb = fc.string({ unit: fc.constantFrom(...'0123456789abcdef'), minLength: 16, maxLength: 24 });
    await fc.assert(
      fc.asyncProperty(
        failureArb,
        reasonArb,
        badStatusArb,
        secretArb,
        secretArb,
        fc.constantFrom<'none' | 'put_mandate' | 'delete_binding' | 'delete_mandate'>('none', 'put_mandate', 'delete_binding', 'delete_mandate'),
        async (failure, reason, status, keySeed, tokenSeed, storeFault) => {
          const PRIVATE_KEY = `PRIVKEY-${keySeed}`;
          const TOKEN = `PERSONTOKEN-${tokenSeed}`;
          const rig = await connectRig(failure, reason, failure === 'publish', status);
          await rig.base.store.replacePerson('https://registry.example', {
            id: 'p1',
            issuer: 'https://registry.example',
            name: 'Ada',
            expiresAt: PAY_NOW + 365 * DAY_MS,
            token: TOKEN,
          });
          // The doubles carry secrets in their own error messages: a leak would show up in the output.
          const poisoned = (): never => {
            throw new Error(`boom ${PRIVATE_KEY} ${TOKEN} ${BINDING_ID} ${MANDATE_ID}`);
          };
          if (storeFault === 'put_mandate') rig.base.store.putMandate = poisoned;
          if (storeFault === 'delete_binding') rig.base.store.deleteBinding = poisoned;
          if (storeFault === 'delete_mandate') rig.base.store.deleteMandate = poisoned;
          const relay = relayDouble(
            failure === 'binding_post_throw' ? 'throw' : failure === 'binding_post_status' ? status : 202,
            failure === 'mandate_post_throw' ? 'throw' : failure === 'mandate_post_status' ? status : 202,
            `fetch failed ${PRIVATE_KEY} ${TOKEN} ${BINDING_ID} ${MANDATE_ID}`,
          );
          const deps: DeliverConnectDeps = { ...rig.deps, fetch: relay.fetchFn };

          const out: string[] = [];
          for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
            vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
              out.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
            });
          }
          let result: DeliverConnectResult | undefined;
          try {
            result = await deliverConnect(rig.offer, validPaymentForm(), deps);
          } catch (error) {
            out.push(String((error as Error).message));
          } finally {
            vi.restoreAllMocks();
          }
          if (result !== undefined) {
            if (!result.ok) out.push(JSON.stringify(result.error));
            else out.push(JSON.stringify({ report: result.report, publish: result.publish ?? null }));
          }

          const credentials = [...relay.bodies.map((b) => (JSON.parse(b || '{}') as { credential?: string }).credential ?? '')];
          for (const m of await rig.base.store.listMandates()) credentials.push(m.credential);
          for (const b of await rig.base.store.listBindings()) credentials.push(b.credential);
          const secrets = [
            ...variants(PRIVATE_KEY),
            ...variants(TOKEN),
            ...variants(BINDING_ID),
            ...variants(MANDATE_ID),
            ...credentials.filter((c) => c.length > 0),
          ];
          const text = out.join('\n');
          for (const secret of secrets) expect(text).not.toContain(secret);
        },
      ),
      { numRuns: RUNS },
    );
  });
});
