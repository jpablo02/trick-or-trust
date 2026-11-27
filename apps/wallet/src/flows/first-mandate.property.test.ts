import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  PAY_OFFER_ID,
  PAY_PAYER,
  PAY_RELAY,
  allPaymentConfirmed,
  newAgentDid,
  paymentRig,
  validPaymentForm,
} from '../testing/payment-mandate.js';
import type { PublishDeps } from './publish-revocations.js';
import { deliverMandate } from './mandate-offer.js';
import type { DeliverMandateDeps } from './mandate-offer.js';
import { publishOnFirstMandate } from './revocation-triggers.js';

/**
 * Feature: live-run-findings, Property 14: One passkey check for the first mandate.
 *
 * **Validates: Requirements 2.3**
 *
 * The flow below is what `MandateForm` must do for the first mandate: deliver the mandate with the list
 * grant, then publish the first list with the grant it got back. It is written against the fixed API
 * (`withListGrant`, a grant passed to `publishOnFirstMandate`); on the unfixed code both are ignored.
 */
const REGISTRY = 'https://registry.example';

type PublishBehavior = 'ok' | 'network';

async function firstMandateFlow(publish: PublishBehavior) {
  const rig = await paymentRig();
  const puts: string[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(PAY_RELAY)) return new Response(null, { status: 202 });
    if (init?.method === 'PUT') {
      puts.push(url);
      if (publish === 'network') throw new TypeError('network down');
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  const offer = {
    agentDid: await newAgentDid(),
    relayOrigin: PAY_RELAY,
    offerId: PAY_OFFER_ID,
    payerAddress: PAY_PAYER,
  };
  // The fixed signature; the unfixed one ignores these two additions.
  const deliverDeps = { ...rig, fetch: fetchFn, withListGrant: true } as DeliverMandateDeps;
  const publishDeps: PublishDeps = {
    config: { registryOrigin: REGISTRY },
    hosts: () => new Set([REGISTRY, PAY_RELAY]),
    fetch: fetchFn,
    gate: rig.gate,
    ledger: rig.ledger,
    store: rig.store,
    clock: rig.clock,
  };
  const delivered = await deliverMandate(offer, validPaymentForm(), allPaymentConfirmed(), deliverDeps);
  const grant = delivered.ok ? (delivered.value as unknown as { grant?: never }).grant : undefined;
  const publishFn = publishOnFirstMandate as (d: PublishDeps, g?: never) => ReturnType<typeof publishOnFirstMandate>;
  if (delivered.ok) await publishFn(publishDeps, grant);
  return { rig, delivered, puts };
}

describe('Property 14: first mandate asks for one passkey check', () => {
  it('requests the gate exactly once, with mandate and revocation-list, and keeps the mandate delivered', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom<PublishBehavior>('ok', 'network'), async (publish) => {
        const { rig, delivered, puts } = await firstMandateFlow(publish);
        expect(delivered.ok).toBe(true);
        // the mandate stays delivered whatever the list step does
        expect(await rig.store.listMandates()).toHaveLength(1);
        // one passkey check, covering both signatures
        expect(rig.request.mock.calls.map((c) => c[0])).toEqual([['mandate', 'revocation-list']]);
        // the list was signed with that grant and sent once
        expect(puts).toHaveLength(1);
      }),
      { numRuns: 6 },
    );
  });
});
