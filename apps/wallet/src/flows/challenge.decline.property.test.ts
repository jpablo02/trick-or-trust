// Wallet Deny: exploration (Property 1) plus Property 14 (record first, single-use, decline only when allowed)
// and Property 15 (approval path unchanged).
// **Validates: Requirements 2.7, 3.5, 3.8**
import * as fc from 'fast-check';
import { compactVerify, decodeProtectedHeader, importJWK } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import { MemoryKeyStore } from '../store/memory-store.js';
import { createWebAuthnDouble, deterministicPrf, type DoubleOutcome } from '../testing/webauthn-double.js';
import { createUnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import { approveChallenge, denyChallenge, receiveChallenge } from './challenge.js';
import type { SigningDeps } from './deps.js';
import { postRelayResponse } from './relay.js';
import { runSetup } from './setup.js';

const T0 = 1_000_000;
const RELAY = 'http://localhost:8787';
const RELAY_ID = 'A'.repeat(43);
const DECLINE_TYP = 'ttt-challenge-decline+jws';

async function setup() {
  const store = new MemoryKeyStore();
  const port = createWebAuthnDouble({ prfOutput: deterministicPrf('decline-exploration') });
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

const arbText = fc.string({ minLength: 1, maxLength: 20 });

describe('Property 1 (exploration): Wallet Deny produces a signed decline and delivers it once', () => {
  it('returns a decline that verifies against the Owner key and posts one request to the Relay response path', async () => {
    const { deps, store } = await setup();
    const owner = await store.getOwner();
    if (owner === undefined) throw new Error('owner key missing');
    let counter = 0;
    await fc.assert(
      fc.asyncProperty(arbText, arbText, async (audience, purpose) => {
        const nonce = `decline-${counter++}`;
        const received = await receiveChallenge({ nonce, audience, purpose, expiresAt: T0 + 60_000 }, deps);
        if (!received.ok) throw new Error('receive failed');

        const result = (await denyChallenge(received.value, deps)) as unknown as
          | { decline?: { jws: string } }
          | undefined;
        const decline = result?.decline;
        expect(decline, 'denyChallenge must return a signed decline').toBeDefined();
        if (decline === undefined) return;

        expect(decodeProtectedHeader(decline.jws).typ).toBe(DECLINE_TYP);
        const key = await importJWK(owner.publicJwk, 'ES256');
        const verified = await compactVerify(decline.jws, key);
        expect(JSON.parse(new TextDecoder().decode(verified.payload))).toEqual({
          nonce,
          aud: audience,
          purpose,
          decision: 'decline',
        });

        const fetchSpy = vi.fn(async () => new Response(null, { status: 202 }));
        const posted = await postRelayResponse(fetchSpy as unknown as typeof fetch, RELAY, RELAY_ID, decline);
        expect(posted.ok).toBe(true);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(String((fetchSpy.mock.calls[0] as unknown[])[0])).toBe(`${RELAY}/v1/challenges/${RELAY_ID}/response`);
      }),
      { numRuns: 3 },
    );
  }, 60_000);
});

async function setupControlled() {
  const store = new MemoryKeyStore();
  const port = createWebAuthnDouble({ prfOutput: deterministicPrf('decline-p14') });
  const time = { now: T0 };
  const clock = () => time.now;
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
  return { deps, store, port, time };
}

describe('Property 14: Wallet Deny is recorded first, is single-use and delivers a decline when it can', () => {
  it('records the denial and activity in every case; a decline exists only if not expired and the gate granted, and it verifies', async () => {
    const { deps, store, port, time } = await setupControlled();
    const owner = await store.getOwner();
    if (owner === undefined) throw new Error('owner key missing');
    const key = await importJWK(owner.publicJwk, 'ES256');
    let counter = 0;
    await fc.assert(
      fc.asyncProperty(
        arbText,
        arbText,
        fc.integer({ min: 0, max: 120_000 }),
        fc.constantFrom<DoubleOutcome>('ok', 'cancel', 'deny', 'timeout'),
        async (audience, purpose, offset, outcome) => {
          const nonce = `p14-${counter++}`;
          time.now = T0;
          const received = await receiveChallenge({ nonce, audience, purpose, expiresAt: T0 + 60_000 }, deps);
          if (!received.ok) throw new Error('receive failed');
          time.now = T0 + offset;
          port.settings.outcome = outcome;
          const before = (await store.listActivity()).length;

          const result = await denyChallenge(received.value, deps);

          expect(result.recorded).toBe('recorded');
          expect((await store.getChallenge(nonce))?.state).toBe('denied');
          const activity = await store.listActivity();
          expect(activity.length - before).toBe(1);
          expect(activity.some((a) => a.kind === 'denied' && a.audience === audience && a.purpose === purpose)).toBe(true);

          const expected = offset < 60_000 && outcome === 'ok';
          expect(result.decline !== undefined).toBe(expected);
          if (result.decline !== undefined) {
            expect(decodeProtectedHeader(result.decline.jws).typ).toBe(DECLINE_TYP);
            const verified = await compactVerify(result.decline.jws, key);
            expect(JSON.parse(new TextDecoder().decode(verified.payload))).toEqual({
              nonce,
              aud: audience,
              purpose,
              decision: 'decline',
            });
          }

          // Single use: the challenge can never be approved afterwards.
          port.settings.outcome = 'ok';
          time.now = T0;
          const approved = await approveChallenge(received.value, deps);
          expect(approved.ok).toBe(false);
          if (!approved.ok) expect(approved.error.code).toBe('already_decided');
        },
      ),
      { numRuns: 12 },
    );
  }, 120_000);
});

describe('Property 15: the approval path is unchanged', () => {
  it('approveChallenge still signs an approval (not a decline) that verifies with the Owner key', async () => {
    const { deps, store } = await setupControlled();
    const owner = await store.getOwner();
    if (owner === undefined) throw new Error('owner key missing');
    const key = await importJWK(owner.publicJwk, 'ES256');
    let counter = 0;
    await fc.assert(
      fc.asyncProperty(arbText, arbText, async (audience, purpose) => {
        const nonce = `p15-${counter++}`;
        const received = await receiveChallenge({ nonce, audience, purpose, expiresAt: T0 + 60_000 }, deps);
        if (!received.ok) throw new Error('receive failed');
        const res = await approveChallenge(received.value, deps);
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(decodeProtectedHeader(res.value.response.jws).typ).toBe('ttt-challenge+jws');
        const verified = await compactVerify(res.value.response.jws, key);
        expect(JSON.parse(new TextDecoder().decode(verified.payload))).toEqual({ nonce, aud: audience, purpose });
        expect((await store.getChallenge(nonce))?.state).toBe('approved');
      }),
      { numRuns: 5 },
    );
  }, 60_000);
});
