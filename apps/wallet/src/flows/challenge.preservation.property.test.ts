// Preservation (Property 2 / 15), Wallet part. Passes on unfixed code and must keep passing after the fix:
// the approval path (approveChallenge, approveChallengeWithMandate, postRelayResponse) is unchanged,
// and a local Deny records the outcome and its activity entry and leaves the challenge unapprovable.
// The return value of denyChallenge is not asserted (it changes by design, requirement 2.7).
// **Validates: Requirements 3.5, 3.8**
import * as fc from 'fast-check';
import { compactVerify, decodeProtectedHeader, importJWK } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import { jwkToDid } from '@trick-or-trust/seal';
import type { PublicJwk } from '@trick-or-trust/seal';
import { MemoryKeyStore } from '../store/memory-store.js';
import { createWebAuthnDouble, deterministicPrf } from '../testing/webauthn-double.js';
import { createUnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import { approveChallenge, denyChallenge, receiveChallenge } from './challenge.js';
import type { SigningDeps } from './deps.js';
import { approveChallengeWithMandate } from './mandate.js';
import type { Confirmations, MandateForm } from './mandate.js';
import { postRelayResponse } from './relay.js';
import { runSetup } from './setup.js';

const T0 = 1_000_000;
const RELAY = 'http://localhost:8787';
const RELAY_ID = 'A'.repeat(43);
const APPROVAL_TYP = 'ttt-challenge+jws';

async function setup() {
  const store = new MemoryKeyStore();
  const port = createWebAuthnDouble({ prfOutput: deterministicPrf('preservation') });
  const clock = () => T0;
  await runSetup({
    port,
    store,
    clock,
    origin: 'https://wallet.test',
    rpId: 'wallet.test',
    checkPlatform: async () => ({ ok: true as const }),
  });
  const ledger = new GrantLedger();
  const gate = createUnlockGate({ port, store, ledger, clock, origin: 'https://wallet.test' });
  const deps: SigningDeps = { gate, ledger, store, clock };
  return { deps, store };
}

async function newAgentDid(): Promise<string> {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as PublicJwk);
  if (!r.ok) throw new Error('did');
  return r.value;
}

const arbText = fc.string({ minLength: 1, maxLength: 20 });
let counter = 0;
const nextNonce = (prefix: string): string => `${prefix}-${counter++}`;

describe('Preservation: Wallet approval path', () => {
  it('approveChallenge signs { nonce, aud, purpose } with typ ttt-challenge+jws and records approved', async () => {
    const { deps, store } = await setup();
    const owner = await store.getOwner();
    if (owner === undefined) throw new Error('owner key missing');
    const key = await importJWK(owner.publicJwk, 'ES256');
    await fc.assert(
      fc.asyncProperty(arbText, arbText, async (audience, purpose) => {
        const nonce = nextNonce('approve');
        const received = await receiveChallenge({ nonce, audience, purpose, expiresAt: T0 + 60_000 }, deps);
        if (!received.ok) throw new Error('receive failed');
        const before = (await store.listActivity()).length;

        const res = await approveChallenge(received.value, deps);
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        const { jws } = res.value.response;
        expect(decodeProtectedHeader(jws).typ).toBe(APPROVAL_TYP);
        const verified = await compactVerify(jws, key);
        expect(JSON.parse(new TextDecoder().decode(verified.payload))).toEqual({ nonce, aud: audience, purpose });

        expect((await store.getChallenge(nonce))?.state).toBe('approved');
        const activity = await store.listActivity();
        expect(activity.length - before).toBe(1);
        expect(activity.some((a) => a.kind === 'approved' && a.audience === audience && a.purpose === purpose)).toBe(true);

        // Single use: a second approval of the same nonce is refused and nothing new is stored.
        const again = await approveChallenge(received.value, deps);
        expect(again.ok).toBe(false);
        if (!again.ok) expect(again.error.code).toBe('already_decided');
        expect((await store.listActivity()).length).toBe(activity.length);
      }),
      { numRuns: 5 },
    );
  }, 60_000);

  it('postRelayResponse posts exactly { jws } to <origin>/v1/challenges/<id>/response and succeeds on 202', async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[A-Za-z0-9_-]{10,80}\.[A-Za-z0-9_-]{5,40}\.[A-Za-z0-9_-]{5,40}$/), async (jws) => {
        const fetchSpy = vi.fn(async () => new Response(null, { status: 202 }));
        const r = await postRelayResponse(fetchSpy as unknown as typeof fetch, RELAY, RELAY_ID, { jws });
        expect(r).toEqual({ ok: true, value: true });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        const call = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
        expect(call[0]).toBe(`${RELAY}/v1/challenges/${RELAY_ID}/response`);
        expect(call[1].method).toBe('POST');
        expect(call[1].body).toBe(JSON.stringify({ jws }));
        expect(call[1].headers).toEqual({ 'content-type': 'application/json' });
      }),
      { numRuns: 20 },
    );
  });

  it('postRelayResponse maps a non-202 answer to rejected and a throw to unreachable', async () => {
    const rejected = await postRelayResponse((async () => new Response(null, { status: 409 })) as typeof fetch, RELAY, RELAY_ID, { jws: 'a.b.c' });
    expect(rejected).toEqual({ ok: false, error: { code: 'rejected' } });
    const down = await postRelayResponse((async () => { throw new Error('x'); }) as typeof fetch, RELAY, RELAY_ID, { jws: 'a.b.c' });
    expect(down).toEqual({ ok: false, error: { code: 'unreachable' } });
  });

  it('approveChallengeWithMandate returns an approval with typ ttt-challenge+jws and stores the mandate', async () => {
    const { deps, store } = await setup();
    const owner = await store.getOwner();
    if (owner === undefined) throw new Error('owner key missing');
    const key = await importJWK(owner.publicJwk, 'ES256');
    const form: MandateForm = { action: 'book', counterparty: 'clinic', maxDurationMinutes: 60, notBefore: T0, notAfter: T0 + 3_600_000 };
    const five: Confirmations = { action: true, counterparty: true, maxDurationMinutes: true, notBefore: true, notAfter: true, unboundAgent: true };
    const nonce = nextNonce('mandate');
    const received = await receiveChallenge({ nonce, audience: 'clinic', purpose: 'book', expiresAt: T0 + 60_000 }, deps);
    if (!received.ok) throw new Error('receive failed');

    const r = await approveChallengeWithMandate(
      { challenge: received.value, agentDid: await newAgentDid(), limits: form, confirmations: five },
      deps,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(decodeProtectedHeader(r.value.response.jws).typ).toBe(APPROVAL_TYP);
    const verified = await compactVerify(r.value.response.jws, key);
    expect(JSON.parse(new TextDecoder().decode(verified.payload))).toEqual({ nonce, aud: 'clinic', purpose: 'book' });
    expect((await store.getChallenge(nonce))?.state).toBe('approved');
    expect(await store.listMandates()).toEqual([r.value.mandate]);
  });
});

describe('Preservation: Wallet local Deny', () => {
  it('records denied with its activity entry, and the challenge can never be approved afterwards', async () => {
    const { deps, store } = await setup();
    await fc.assert(
      fc.asyncProperty(arbText, arbText, async (audience, purpose) => {
        const nonce = nextNonce('deny');
        const received = await receiveChallenge({ nonce, audience, purpose, expiresAt: T0 + 60_000 }, deps);
        if (!received.ok) throw new Error('receive failed');
        const before = (await store.listActivity()).length;

        await denyChallenge(received.value, deps);

        expect((await store.getChallenge(nonce))?.state).toBe('denied');
        const activity = await store.listActivity();
        expect(activity.length - before).toBe(1);
        expect(activity.some((a) => a.kind === 'denied' && a.audience === audience && a.purpose === purpose)).toBe(true);

        const approve = await approveChallenge(received.value, deps);
        expect(approve.ok).toBe(false);
        if (!approve.ok) expect(approve.error.code).toBe('already_decided');
        expect((await store.getChallenge(nonce))?.state).toBe('denied');

        // A second Deny does not add another activity entry.
        await denyChallenge(received.value, deps);
        expect((await store.listActivity()).length).toBe(activity.length);
      }),
      { numRuns: 5 },
    );
  }, 60_000);

  it('a challenge approved first cannot be turned into denied', async () => {
    const { deps, store } = await setup();
    const nonce = nextNonce('approved-then-deny');
    const received = await receiveChallenge({ nonce, audience: 'a', purpose: 'p', expiresAt: T0 + 60_000 }, deps);
    if (!received.ok) throw new Error('receive failed');
    expect((await approveChallenge(received.value, deps)).ok).toBe(true);
    await denyChallenge(received.value, deps);
    expect((await store.getChallenge(nonce))?.state).toBe('approved');
  });
});
