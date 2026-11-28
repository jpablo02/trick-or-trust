import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Did } from '@trick-or-trust/seal';
import {
  PAY_NOW,
  PAY_OFFER_ID,
  PAY_PAYER,
  PAY_RELAY,
  allPaymentConfirmed,
  newAgentDid,
  paymentRig,
  validPaymentForm,
} from '../testing/payment-mandate.js';
import { NOW, makeRig } from '../testing/publish-rig.js';
import type { UnlockDenial, UnlockGate } from '../unlock/gate.js';
import type { Grant, GrantSteps } from '../unlock/grant-ledger.js';
import { deliverMandate } from './mandate-offer.js';
import type { PublishDeps } from './publish-revocations.js';
import { publishOnFirstMandate, revokeAndPublish } from './revocation-triggers.js';

/**
 * Feature: live-run-findings, Property 15: Preservation of later mandates and revocation.
 *
 * **Validates: Requirements 3.3**
 *
 * Observed on the unfixed code (and required to stay true after the fix):
 * - a mandate with a list already stored or published asks for one `['mandate']` check and signs no list;
 * - `revokeAndPublish` asks for one `['revoke', 'revocation-list']` check;
 * - a denied, cancelled or timed-out passkey delivers and publishes nothing;
 * - every grant that was minted ends consumed or released.
 */
const REGISTRY = 'https://registry.example';

type ListState = 'published' | 'stored' | 'both';
type PublishBehavior = 'ok' | 'network' | 'status500';
type Denial = Extract<UnlockDenial, 'cancelled' | 'timeout' | 'verification_failed'>;

const listStates = fc.constantFrom<ListState>('published', 'stored', 'both');
const publishBehaviors = fc.constantFrom<PublishBehavior>('ok', 'network', 'status500');
const denials = fc.constantFrom<Denial>('cancelled', 'timeout', 'verification_failed');

/** The wallet rig with a gate that records every request and every grant it mints. */
async function walletRig(denial?: Denial) {
  const rig = await paymentRig();
  const requests: GrantSteps[] = [];
  const grants: Grant[] = [];
  const gate: UnlockGate = {
    mode: async () => 'policy',
    request: async (steps) => {
      requests.push(steps);
      if (denial !== undefined) return { ok: false, reason: denial };
      const grant = rig.ledger.mint(steps, PAY_NOW);
      grants.push(grant);
      return { ok: true, grant };
    },
  };
  return { ...rig, gate, requests, grants };
}

/** True when the ledger no longer lets the grant take any step (consumed, released or unknown). */
function spent(rig: { ledger: { take: (g: Grant, s: Grant['steps'][number], n: number) => { ok: boolean } } }, g: Grant) {
  return g.steps.every((step) => !rig.ledger.take(g, step, PAY_NOW).ok);
}

describe('Property 15: later mandates sign only the mandate', () => {
  it('asks once for [mandate], signs no list and sends nothing to the registry', async () => {
    await fc.assert(
      fc.asyncProperty(listStates, publishBehaviors, async (state, publish) => {
        const rig = await walletRig();
        if (state !== 'stored') await rig.store.setPublishedVersion(3);
        if (state !== 'published') await rig.store.setSignedList('signed.list.text');
        const registryCalls: string[] = [];
        const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.startsWith(PAY_RELAY)) return new Response(null, { status: 202 });
          registryCalls.push(`${init?.method ?? 'GET'} ${url}`);
          if (publish === 'network') throw new TypeError('network down');
          return new Response(null, { status: publish === 'ok' ? 204 : 500 });
        }) as typeof fetch;
        const offer = {
          agentDid: await newAgentDid(),
          relayOrigin: PAY_RELAY,
          offerId: PAY_OFFER_ID,
          payerAddress: PAY_PAYER,
        };
        const publishDeps: PublishDeps = {
          config: { registryOrigin: REGISTRY },
          hosts: () => new Set([REGISTRY, PAY_RELAY]),
          fetch: fetchFn,
          gate: rig.gate,
          ledger: rig.ledger,
          store: rig.store,
          clock: rig.clock,
        };
        const delivered = await deliverMandate(offer, validPaymentForm(), allPaymentConfirmed(), {
          ...rig,
          fetch: fetchFn,
        });
        expect(delivered.ok).toBe(true);
        // what MandateForm does after a delivery
        expect(await publishOnFirstMandate(publishDeps)).toBeUndefined();

        expect(rig.requests).toEqual([['mandate']]);
        expect(registryCalls).toEqual([]);
        expect(await rig.store.listMandates()).toHaveLength(1);
        expect(rig.grants.every((g) => spent(rig, g))).toBe(true);
      }),
      { numRuns: 12 },
    );
  });
});

describe('Property 15: revokeAndPublish asks once', () => {
  it('makes one [revoke, revocation-list] request whatever the publish does, and spends the grant', async () => {
    await fc.assert(
      fc.asyncProperty(publishBehaviors, async (publish) => {
        const rig = await makeRig();
        await rig.store.putBinding({
          id: 'b1',
          agentDid: 'did:jwk:agent' as Did,
          expiresAt: NOW + 1000,
          credential: 'x',
          createdAt: 0,
        });
        const grants: Grant[] = [];
        const inner = rig.deps.gate;
        const deps: PublishDeps = {
          ...rig.deps,
          gate: {
            request: async (steps) => {
              const r = await inner.request(steps);
              if (r.ok) grants.push(r.grant);
              return r;
            },
          },
        };
        rig.behavior.put = publish === 'ok' ? 'ok' : publish === 'network' ? 'throw' : 'status500';
        const { result } = await revokeAndPublish({ id: 'b1' }, deps);
        expect(result.ok).toBe(true);
        expect(rig.gateCalls).toEqual([['revoke', 'revocation-list']]);
        expect(grants).toHaveLength(1);
        expect(grants.every((g) => g.steps.every((s) => !rig.ledger.take(g, s, NOW).ok))).toBe(true);
      }),
      { numRuns: 6 },
    );
  });
});

describe('Property 15: a failed passkey delivers and publishes nothing', () => {
  it('a denied mandate delivery stores nothing and posts nothing, for any list state', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<ListState | 'none'>('none', 'published', 'stored', 'both'),
        denials,
        async (state, denial) => {
          const rig = await walletRig(denial);
          if (state === 'published' || state === 'both') await rig.store.setPublishedVersion(3);
          if (state === 'stored' || state === 'both') await rig.store.setSignedList('signed.list.text');
          const calls: string[] = [];
          const fetchFn = (async (input: RequestInfo | URL) => {
            calls.push(String(input));
            return new Response(null, { status: 202 });
          }) as typeof fetch;
          const offer = {
            agentDid: await newAgentDid(),
            relayOrigin: PAY_RELAY,
            offerId: PAY_OFFER_ID,
            payerAddress: PAY_PAYER,
          };
          const delivered = await deliverMandate(offer, validPaymentForm(), allPaymentConfirmed(), {
            ...rig,
            fetch: fetchFn,
          });
          expect(delivered).toEqual({ ok: false, error: { code: 'unlock_denied', reason: denial } });
          expect(await rig.store.listMandates()).toHaveLength(0);
          expect(calls).toEqual([]);
          expect(rig.grants).toHaveLength(0);
        },
      ),
      { numRuns: 12 },
    );
  });

  it('a denied revocation publishes nothing and mints no grant', async () => {
    await fc.assert(
      fc.asyncProperty(denials, async (denial) => {
        const rig = await makeRig();
        await rig.store.putBinding({
          id: 'b1',
          agentDid: 'did:jwk:agent' as Did,
          expiresAt: NOW + 1000,
          credential: 'x',
          createdAt: 0,
        });
        const deps: PublishDeps = {
          ...rig.deps,
          gate: {
            request: async (steps) => {
              rig.gateCalls.push(steps);
              return { ok: false, reason: denial };
            },
          },
        };
        const { result, publish } = await revokeAndPublish({ id: 'b1' }, deps);
        expect(result).toEqual({ ok: false, error: { code: 'not_approved', reason: denial } });
        expect(publish).toBeUndefined();
        expect(rig.puts).toHaveLength(0);
        expect(rig.gateCalls).toEqual([['revoke', 'revocation-list']]);
      }),
      { numRuns: 6 },
    );
  });
});
