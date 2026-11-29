import { jwkToDid } from '@trick-or-trust/seal';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DAY_MS, PAY_NOW, PAY_PAYER, PAY_RELAY, newAgentDid, paymentRig, validPaymentForm } from '../testing/payment-mandate.js';
import type { UnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import type { Grant, GrantPurpose, TakeResult } from '../unlock/grant-ledger.js';
import { RECEIVE_INSTRUCTION, retryConnectMandate } from './connect.js';
import type { ConnectOffer, RetryConnectDeps } from './connect.js';

const RUNS = 100;
const BINDING_ID = 'A'.repeat(43);
const MANDATE_ID = 'B'.repeat(43);
const ALL_STEPS: GrantPurpose[] = ['proof', 'binding', 'challenge', 'mandate', 'revoke', 'revocation-list'];

/** A ledger that records every successful take per step. */
class RecordingLedger extends GrantLedger {
  readonly signed: Record<string, number> = {};
  override take(grant: Grant, step: GrantPurpose, now: number): TakeResult {
    const r = super.take(grant, step, now);
    if (r.ok) this.signed[step] = (this.signed[step] ?? 0) + 1;
    return r;
  }
}

const badStatusArb = fc.constantFrom(200, 201, 204, 302, 400, 403, 404, 409, 410, 500, 503);

async function retryRig(opts: { due: boolean; mandateStatus: number | 'throw'; hosts?: ReadonlySet<string> }) {
  const base = await paymentRig();
  await base.store.replacePerson('https://registry.example', {
    id: 'p1',
    issuer: 'https://registry.example',
    name: 'Ada',
    expiresAt: PAY_NOW + 365 * DAY_MS,
    token: 'not-a-real-token',
  });
  if (!opts.due) await base.store.setPublishedVersion(1);
  const ledger = new RecordingLedger();
  const grants: Grant[] = [];
  const requested: (readonly string[])[] = [];
  const gate: UnlockGate = {
    mode: async () => 'policy',
    request: async (steps) => {
      requested.push(steps);
      const grant = ledger.mint(steps, PAY_NOW);
      grants.push(grant);
      return { ok: true, grant } as const;
    },
  };
  const posted: string[] = [];
  const fetchFn = (async (url: string) => {
    posted.push(url.split('/')[5] ?? '');
    if (opts.mandateStatus === 'throw') throw new TypeError('network down');
    return new Response(null, { status: opts.mandateStatus });
  }) as unknown as typeof fetch;
  const offer: ConnectOffer = {
    agentDid: await newAgentDid(),
    relayOrigin: PAY_RELAY,
    bindingOfferId: BINDING_ID,
    mandateOfferId: MANDATE_ID,
    payerAddress: PAY_PAYER,
    proposedLimits: validPaymentForm(),
  };
  const deps: RetryConnectDeps = {
    gate,
    ledger,
    store: base.store,
    clock: base.clock,
    fetch: fetchFn,
    validityDays: 30,
    hosts: () => opts.hosts ?? new Set([PAY_RELAY]),
    // The publish double always fails: the retry must still keep the mandate.
    publish: {
      config: { registryOrigin: 'https://registry.example' },
      fetch: (async () => new Response(null, { status: 500 })) as unknown as typeof fetch,
      hosts: () => new Set(['https://registry.example']),
      gate,
      ledger,
      store: base.store,
      clock: base.clock,
    },
  };
  return { base, ledger, grants, requested, posted, offer, deps };
}

function expectRetired(rig: { ledger: RecordingLedger; grants: Grant[] }) {
  for (const grant of rig.grants) {
    for (const step of ALL_STEPS) {
      expect(rig.ledger.take(grant, step, PAY_NOW).ok).toBe(false);
    }
  }
}

describe('Feature: one-qr-connect, Property 19: "Try Again" only ever re-signs the mandate', () => {
  it('asks for one grant, signs only the mandate (at most once), posts only the Mandate_Offer and retires the grant', async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.oneof(fc.constant<number | 'throw'>(202), fc.constant<number | 'throw'>('throw'), badStatusArb), async (due, status) => {
        const rig = await retryRig({ due, mandateStatus: status });
        const r = await retryConnectMandate(rig.offer, validPaymentForm(), rig.deps);

        // Exactly one grant, with exactly the steps the retry needs (9.3).
        expect(rig.requested).toEqual([due ? ['mandate', 'revocation-list'] : ['mandate']]);
        expect(rig.grants).toHaveLength(1);

        // The binding is never signed, stored or posted again (9.3).
        const signedBinding = rig.ledger.signed.binding ?? 0;
        expect(signedBinding).toBe(0);
        expect(rig.ledger.signed.mandate ?? 0).toBeLessThanOrEqual(1);
        expect(rig.posted.every((id) => id === MANDATE_ID)).toBe(true);
        expect(rig.posted.length).toBeLessThanOrEqual(1);
        expect(await rig.base.store.listBindings()).toEqual([]);

        // Each kind at most once, and the grant ends retired.
        for (const count of Object.values(rig.ledger.signed)) expect(count).toBeLessThanOrEqual(1);
        expectRetired(rig);

        if (status === 202) {
          expect(r.ok).toBe(true);
          expect(rig.ledger.signed.mandate).toBe(1);
          expect(rig.posted).toEqual([MANDATE_ID]);
          expect(await rig.base.store.listMandates()).toHaveLength(1);
          if (r.ok) expect(r.publish !== undefined).toBe(due);
        } else {
          expect(r.ok).toBe(false);
          expect(await rig.base.store.listMandates()).toEqual([]);
        }
      }),
      { numRuns: RUNS },
    );
  });

  it('only 404 and 409 yield the `ttt-pay mandate receive` instruction; any other non-202 is mandate_rejected', async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), badStatusArb, async (due, status) => {
        const rig = await retryRig({ due, mandateStatus: status });
        const r = await retryConnectMandate(rig.offer, validPaymentForm(), rig.deps);
        if (status === 404 || status === 409) {
          expect(r).toEqual({
            ok: false,
            error: { code: 'mandate_offer_gone', instruction: 'ttt-pay mandate receive', status },
          });
        } else {
          expect(r).toEqual({ ok: false, error: { code: 'mandate_rejected', status } });
        }
        expect(RECEIVE_INSTRUCTION).toBe('ttt-pay mandate receive');
        expect(rig.posted).toEqual([MANDATE_ID]);
        expect(rig.ledger.signed.binding ?? 0).toBe(0);
        expect(await rig.base.store.listMandates()).toEqual([]);
        expectRetired(rig);
      }),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: one-qr-connect, Property 12: host and own-key checks re-run on the retry path', () => {
  const hostArb = fc
    .webUrl({ validSchemes: ['https'], withFragments: false, withQueryParameters: false })
    .map((u) => new URL(u).origin)
    .filter((o) => o !== PAY_RELAY);

  it('a relay origin outside the allowed hosts is rejected with no passkey request, signature or post', async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.array(hostArb, { maxLength: 4 }), async (due, others) => {
        const rig = await retryRig({ due, mandateStatus: 202, hosts: new Set(others) });
        const r = await retryConnectMandate(rig.offer, validPaymentForm(), rig.deps);
        expect(r).toEqual({ ok: false, error: { code: 'host_not_allowed' } });
        expect(rig.requested).toEqual([]);
        expect(rig.ledger.signed).toEqual({});
        expect(rig.posted).toEqual([]);
        expect(await rig.base.store.listMandates()).toEqual([]);
        expect(await rig.base.store.listBindings()).toEqual([]);
      }),
      { numRuns: RUNS },
    );
  });

  it('an agent DID equal to the Owner DID is rejected with no passkey request, signature or post', async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), async (due) => {
        const rig = await retryRig({ due, mandateStatus: 202 });
        const owner = await rig.base.store.getOwner();
        const did = jwkToDid(owner!.publicJwk);
        if (!did.ok) throw new Error('owner did');
        const r = await retryConnectMandate({ ...rig.offer, agentDid: did.value }, validPaymentForm(), rig.deps);
        expect(r).toEqual({ ok: false, error: { code: 'own_key' } });
        expect(rig.requested).toEqual([]);
        expect(rig.ledger.signed).toEqual({});
        expect(rig.posted).toEqual([]);
        expect(await rig.base.store.listMandates()).toEqual([]);
      }),
      { numRuns: RUNS },
    );
  });

  it('the allowed hosts are read again on every retry, not remembered from an earlier pass', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 4 }), async (allowedSeq) => {
        const rig = await retryRig({ due: false, mandateStatus: 404 });
        let calls = 0;
        const deps: RetryConnectDeps = {
          ...rig.deps,
          hosts: () => new Set(allowedSeq[Math.min(calls++, allowedSeq.length - 1)] ? [PAY_RELAY] : []),
        };
        for (const allowed of allowedSeq) {
          const before = rig.requested.length;
          const r = await retryConnectMandate(rig.offer, validPaymentForm(), deps);
          if (allowed) expect(r).toMatchObject({ ok: false, error: { code: 'mandate_offer_gone' } });
          else {
            expect(r).toEqual({ ok: false, error: { code: 'host_not_allowed' } });
            expect(rig.requested.length).toBe(before);
          }
        }
        expect(calls).toBe(allowedSeq.length);
      }),
      { numRuns: RUNS },
    );
  });
});
