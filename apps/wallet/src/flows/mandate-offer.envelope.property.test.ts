import { createPersonPresentation, issuePersonCredential, jwkToDid } from '@trick-or-trust/seal';
import type { PrivateJwk, PublicJwk } from '@trick-or-trust/seal';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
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
import { ENVELOPE_MAX_BYTES, buildDeliveryCredential, deliverMandate } from './mandate-offer.js';
import type { DeliveryReport } from './mandate-offer.js';

// Delivery envelope, Wallet side. **Validates: Requirements 16.1 to 16.4**

const bytes = (s: string): number => new TextEncoder().encode(s).length;

async function registry(): Promise<{ priv: PrivateJwk; issuer: string }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const priv = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as unknown as PrivateJwk;
  const { kty, crv, x, y } = priv as unknown as Record<string, string>;
  const did = jwkToDid({ kty, crv, x, y } as unknown as PublicJwk);
  if (!did.ok) throw new Error('did');
  return { priv, issuer: did.value };
}

async function addPerson(
  rig: Awaited<ReturnType<typeof paymentRig>>,
  reg: Awaited<ReturnType<typeof registry>>,
  name: string,
  expiresAt: number,
): Promise<string> {
  const issued = await issuePersonCredential(
    { registryKey: reg.priv, ownerDid: rig.did, claims: { name }, expiresAt: PAY_NOW + 86_400_000 },
    { clock: () => PAY_NOW },
  );
  if (!issued.ok) throw new Error('issue');
  await rig.store.replacePerson(reg.issuer, {
    id: issued.value.id,
    issuer: reg.issuer,
    name,
    expiresAt,
    token: issued.value.credential,
  });
  return issued.value.credential;
}

async function run(rig: Awaited<ReturnType<typeof paymentRig>>, sharePerson: boolean) {
  const offer = { agentDid: await newAgentDid(), relayOrigin: PAY_RELAY, offerId: PAY_OFFER_ID, payerAddress: PAY_PAYER };
  let posted = '';
  let report: DeliveryReport | undefined;
  const fetchStub = (async (_url: string, init?: RequestInit) => {
    posted = (JSON.parse(String(init?.body)) as { credential: string }).credential;
    return new Response(null, { status: 202 });
  }) as unknown as typeof fetch;
  const r = await deliverMandate(offer, validPaymentForm(), allPaymentConfirmed(), {
    ...rig,
    fetch: fetchStub,
    sharePerson,
    onDelivery: (x) => {
      report = x;
    },
  });
  if (!r.ok) throw new Error(`delivery failed: ${r.error.code}`);
  return { mandate: r.value, posted, report };
}

const nameArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9 ]{0,200}$/);

// Feature: gatekeeper, Property 24: Delivery
describe('Feature: gatekeeper, Property 24: Delivery (Wallet side)', () => {
  it('the envelope parses back to the same mandate and person presentation and never exceeds the limit', async () => {
    const reg = await registry();
    await fc.assert(
      fc.asyncProperty(nameArb, async (name) => {
        const rig = await paymentRig();
        const token = await addPerson(rig, reg, name, PAY_NOW + 86_400_000);
        const { mandate, posted, report } = await run(rig, true);
        expect(bytes(posted)).toBeLessThanOrEqual(ENVELOPE_MAX_BYTES);
        expect(report).toEqual({ shared: true });
        const env = JSON.parse(posted) as { v: number; mandate: string; person: string };
        expect(Object.keys(env).sort()).toEqual(['mandate', 'person', 'v']);
        expect(env.v).toBe(1);
        expect(env.mandate).toBe(mandate.credential);
        const expected = await createPersonPresentation({ credential: token });
        expect(expected.ok && env.person === expected.value.presentation).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it('falls back to the plain mandate when there is no valid person credential or no agreement', async () => {
    const reg = await registry();
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('none', 'expired', 'declined'), async (kind) => {
        const rig = await paymentRig();
        if (kind === 'expired') await addPerson(rig, reg, 'Old Name', PAY_NOW);
        if (kind === 'declined') await addPerson(rig, reg, 'New Name', PAY_NOW + 86_400_000);
        const { mandate, posted, report } = await run(rig, false);
        expect(posted).toBe(mandate.credential);
        expect(report?.shared).toBe(false);
        expect(report?.notice).toBe(kind === 'declined' ? 'not_shared' : 'no_person');
      }),
      { numRuns: 100 },
    );
  });

  it('never builds an envelope above the limit: a larger one falls back to the plain mandate', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z0-9_.~-]{1,7000}$/), fc.stringMatching(/^[A-Za-z0-9_.~-]{1,7000}$/), (mandate, person) => {
        const out = buildDeliveryCredential(mandate, person);
        expect(bytes(out.credential)).toBeLessThanOrEqual(Math.max(ENVELOPE_MAX_BYTES, bytes(mandate)));
        if (out.report.shared) {
          expect(bytes(out.credential)).toBeLessThanOrEqual(ENVELOPE_MAX_BYTES);
          expect(JSON.parse(out.credential)).toEqual({ v: 1, mandate, person });
        } else {
          expect(out.credential).toBe(mandate);
          expect(out.report.notice).toBe('too_large');
        }
      }),
      { numRuns: 100 },
    );
  });
});
