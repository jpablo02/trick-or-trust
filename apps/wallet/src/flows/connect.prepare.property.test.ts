import { decodeConnectPayload, encodeConnectPayload } from '@trick-or-trust/guard/wire';
import type { ConnectPayload } from '@trick-or-trust/guard/wire';
import { PAYMENT_ACTION, jwkToDid } from '@trick-or-trust/seal';
import type { Did, PublicJwk } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { prepareConnectOffer, validateConnectForm } from './connect.js';
import { validateMandateForm } from './mandate.js';
import type { PaymentMandateForm } from './mandate.js';

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;
const RELAY = 'https://relay.example';
const HOSTS: ReadonlySet<string> = new Set([RELAY]);
const RUNS = 200;

async function newDid(): Promise<Did> {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as PublicJwk);
  if (!r.ok) throw new Error('did');
  return r.value;
}

let AGENT: Did;
let OWNER: Did;
beforeAll(async () => {
  [AGENT, OWNER] = [await newDid(), await newDid()];
});

const PAYER = `0x${'a'.repeat(40)}`;
const COUNTERPARTIES = ['https://shop.example', 'https://lab.example:8443', 'http://localhost:3000'];

const payloadFor = (did: string, over: Partial<ConnectPayload> = {}): ConnectPayload => ({
  did,
  relay: RELAY,
  bindingId: 'A'.repeat(43),
  mandateId: 'B'.repeat(43),
  payer: PAYER,
  counterparty: COUNTERPARTIES[0] as string,
  maxPerPayment: '20000',
  maxPerDay: '100000',
  days: '90',
  ...over,
});

/** The form an Owner would type for the same values (built by hand, not through proposedLimitsFrom). */
const typedForm = (
  counterparty: string,
  pp: number,
  pd: number,
  days: number,
): PaymentMandateForm => ({
  action: PAYMENT_ACTION,
  counterparty,
  maxAmountPerPayment: pp,
  maxAmountPerDay: pd,
  payerAddress: PAYER,
  notBefore: NOW,
  notAfter: NOW + days * DAY,
});

// Amounts straddle the valid range 1..1_000_000_000 and the 18-digit decode bound.
const amount = fc.oneof(
  fc.integer({ min: 0, max: 50 }),
  fc.integer({ min: 0, max: 1_100_000_000 }),
  fc.bigInt({ min: 0n, max: 999_999_999_999_999_999n }),
);

describe('Feature: one-qr-connect, Property 11', () => {
  it('accepts proposed limits iff validateMandateForm accepts the same values typed in', () => {
    // **Validates: Requirements 6.7, 6.8, 13.1, 13.2**
    fc.assert(
      fc.property(
        fc.constantFrom(...COUNTERPARTIES),
        amount,
        amount,
        fc.constantFrom(7, 30, 90),
        (counterparty, pp, pd, days) => {
          const payload = encodeConnectPayload(
            payloadFor(AGENT, { counterparty, maxPerPayment: pp.toString(), maxPerDay: pd.toString(), days: String(days) }),
          );
          const typed = typedForm(counterparty, Number(pp), Number(pd), days);
          const expected = validateMandateForm(typed, NOW);
          const r = prepareConnectOffer(payload, HOSTS, OWNER, true, NOW);
          if (expected.ok) {
            expect(r.ok).toBe(true);
            if (r.ok) expect(r.value.proposedLimits).toEqual(typed);
          } else {
            expect(r).toMatchObject({ ok: false, error: 'invalid_limits' });
            if (!r.ok && r.error === 'invalid_limits') expect(r.fields).toEqual(expected.error.fields);
          }
        },
      ),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: one-qr-connect, Property 12', () => {
  const noOffer = (r: ReturnType<typeof prepareConnectOffer>): void => {
    expect(r.ok).toBe(false);
    expect('value' in r).toBe(false);
  };

  it('returns invalid_qr and no offer for any text that is not a Connect_Payload', () => {
    // **Validates: Requirements 6.9, 6.11, 13.2**
    const good = encodeConnectPayload(payloadFor(AGENT));
    const text = fc.oneof(
      fc.string(),
      fc.string().map((s) => `trickortrust://connect?${s}`),
      fc.integer({ min: 0, max: good.length - 1 }).map((n) => good.slice(0, n)),
      fc.constantFrom('did', 'relay', 'bid', 'mid', 'payer', 'cp', 'maxpp', 'maxpd', 'days', 'v').map((f) =>
        good.replace(new RegExp(`([?&])${f}=[^&]*`), '$1'),
      ),
      fc.constantFrom(...['did', 'days', 'cp', 'maxpp']).map((f) => `${good}&${f}=x`),
    );
    fc.assert(
      fc.property(
        text.filter((t) => !decodeConnectPayload(t).ok),
        (t) => {
          const r = prepareConnectOffer(t, HOSTS, OWNER, true, NOW);
          noOffer(r);
          expect(r).toEqual({ ok: false, error: 'invalid_qr' });
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('returns host_not_allowed and no offer when the relay is outside the Allowed_Hosts', () => {
    // **Validates: Requirements 6.12, 13.7**
    const hosts = fc.array(fc.constantFrom('https://a.example', 'https://b.example', 'https://relay.example:8443', 'http://relay.example'));
    fc.assert(
      fc.property(hosts, (list) => {
        const r = prepareConnectOffer(encodeConnectPayload(payloadFor(AGENT)), new Set(list), OWNER, true, NOW);
        noOffer(r);
        expect(r).toEqual({ ok: false, error: 'host_not_allowed' });
      }),
      { numRuns: RUNS },
    );
  });

  it('returns own_key and no offer when the agent DID is the Owner DID', () => {
    // **Validates: Requirements 6.13, 13.8**
    fc.assert(
      fc.property(fc.boolean(), amount, (hasPerson, pd) => {
        const text = encodeConnectPayload(payloadFor(OWNER, { maxPerDay: pd.toString() }));
        const r = prepareConnectOffer(text, HOSTS, OWNER, hasPerson, NOW);
        noOffer(r);
        expect(r).toEqual({ ok: false, error: 'own_key' });
      }),
      { numRuns: RUNS },
    );
  });

  it('returns no_person and no_owner without an offer, whatever the limits', () => {
    // **Validates: Requirements 6.10, 6.11**
    fc.assert(
      fc.property(amount, amount, fc.integer({ min: 0, max: 999 }), (pp, pd, days) => {
        const text = encodeConnectPayload(
          payloadFor(AGENT, { maxPerPayment: pp.toString(), maxPerDay: pd.toString(), days: String(days) }),
        );
        const noPerson = prepareConnectOffer(text, HOSTS, OWNER, false, NOW);
        noOffer(noPerson);
        expect(noPerson).toEqual({ ok: false, error: 'no_person' });
        const noOwner = prepareConnectOffer(text, HOSTS, undefined, true, NOW);
        noOffer(noOwner);
        expect(noOwner).toEqual({ ok: false, error: 'no_owner' });
      }),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: one-qr-connect, Property 13', () => {
  const base = typedForm(COUNTERPARTIES[0] as string, 20000, 100000, 1);

  it('names only validity for any days outside {7, 30, 90}, whatever the form dates', () => {
    // **Validates: Requirements 6.8, 6.15, 10.11**
    const outside = fc.oneof(
      fc.integer({ min: -1000, max: 100000 }).filter((n) => ![7, 30, 90].includes(n)),
      fc.double({ min: -10, max: 200, noInteger: true }),
      fc.constantFrom(Number.NaN, Infinity, -Infinity),
    );
    fc.assert(
      fc.property(outside, fc.integer({ min: 1, max: 200 * DAY }), (days, offset) => {
        const form = { ...base, notAfter: NOW + offset };
        expect(validateConnectForm(form, NOW, days)).toEqual({ ok: false, error: { fields: ['validity'] } });
      }),
      { numRuns: RUNS },
    );
  });

  it('rejects a payload whose days are not 7, 30 or 90, naming validity', () => {
    // **Validates: Requirements 6.15, 13.2**
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 999 }).filter((n) => ![7, 30, 90].includes(n)), (days) => {
        const text = encodeConnectPayload(payloadFor(AGENT, { days: String(days) }));
        expect(prepareConnectOffer(text, HOSTS, OWNER, true, NOW)).toEqual({
          ok: false,
          error: 'invalid_limits',
          fields: ['validity'],
        });
      }),
      { numRuns: RUNS },
    );
  });

  it('derives notAfter = now + days and notBefore = now for 7, 30 and 90, ignoring typed dates', () => {
    // **Validates: Requirements 6.15, 10.10, 10.11**
    fc.assert(
      fc.property(
        fc.constantFrom(7, 30, 90),
        fc.integer({ min: -100 * DAY, max: 200 * DAY }),
        fc.integer({ min: 1_000_000_000_000, max: 4_000_000_000_000 }),
        (days, offset, now) => {
          const form = { ...base, notBefore: now + offset, notAfter: now + offset * 2 };
          const r = validateConnectForm(form, now, days);
          expect(r.ok).toBe(true);
          if (r.ok) {
            expect(r.value).toMatchObject({ notBefore: now, notAfter: now + days * DAY });
            expect(r.value.notAfter).toBeLessThanOrEqual(now + 90 * DAY);
          }
        },
      ),
      { numRuns: RUNS },
    );
  });
});
