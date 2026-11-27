import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { HostNotAllowedError } from '../hosts.js';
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
import { deliverMandate } from './mandate-offer.js';
// What the Relay stub does: answer with a status, throw a network error, or throw the host guard's error.
type Answer = { kind: 'status'; status: number } | { kind: 'throw' } | { kind: 'blocked' };
const answerArb: fc.Arbitrary<Answer> = fc.oneof(
  fc.integer({ min: 200, max: 599 }).map((status): Answer => ({ kind: 'status', status })),
  fc.constant<Answer>({ kind: 'throw' }),
  fc.constant<Answer>({ kind: 'blocked' }),
);
const stub = (a: Answer): typeof fetch =>
  (async () => {
    if (a.kind === 'throw') throw new Error('network down');
    if (a.kind === 'blocked') throw new HostNotAllowedError(PAY_RELAY);
    return new Response(null, { status: a.status });
  }) as unknown as typeof fetch;
// Feature: agent-payments, Property 25: Mandate delivery rollback
describe('Feature: agent-payments, Property 25: Mandate delivery rollback', () => {
  it('keeps the mandate only for 202; any other answer or network failure leaves none, and the grant is released', async () => {
    const offer = { agentDid: await newAgentDid(), relayOrigin: PAY_RELAY, offerId: PAY_OFFER_ID, payerAddress: PAY_PAYER };
    await fc.assert(
      fc.asyncProperty(answerArb, async (answer) => {
        const rig = await paymentRig();
        const r = await deliverMandate(offer, validPaymentForm(), allPaymentConfirmed(), { ...rig, fetch: stub(answer) });
        const stored = await rig.store.listMandates();
        const delivered = answer.kind === 'status' && answer.status === 202;
        expect(r.ok).toBe(delivered);
        if (delivered && r.ok) {
          expect(stored).toEqual([r.value]);
        } else {
          expect(stored).toEqual([]);
        }
        // The grant never stays usable, whatever happened.
        expect(rig.grants).toHaveLength(1);
        expect(rig.ledger.take(rig.grants[0] as never, 'mandate', PAY_NOW).ok).toBe(false);
      }),
      { numRuns: 100 },
    );
  });
  it('removes the mandate when the Relay never answers and the request times out', async () => {
    const offer = { agentDid: await newAgentDid(), relayOrigin: PAY_RELAY, offerId: PAY_OFFER_ID, payerAddress: PAY_PAYER };
    const rig = await paymentRig();
    const r = await deliverMandate(offer, validPaymentForm(), allPaymentConfirmed(), {
      ...rig,
      timeoutMs: 5,
      fetch: ((_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        })) as unknown as typeof fetch,
    });
    expect(r).toEqual({ ok: false, error: { code: 'relay_unreachable' } });
    expect(await rig.store.listMandates()).toEqual([]);
  });
});
