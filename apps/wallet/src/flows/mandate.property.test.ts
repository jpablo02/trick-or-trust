import { authorize, jwkToDid, verifyMandate } from '@trick-or-trust/seal';
import type { PublicJwk } from '@trick-or-trust/seal';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { generateProtectedKey, ownerDidFromJwk } from '../key-protection.js';
import { MemoryKeyStore } from '../store/memory-store.js';
import type { PasskeyRecord } from '../store/types.js';
import type { UnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import type { GrantSteps } from '../unlock/grant-ledger.js';
import { receiveChallenge } from './challenge.js';
import type { SigningDeps } from './deps.js';
import { approveChallengeWithMandate, validateMandateForm } from './mandate.js';
import type { ActionMandateForm, Confirmations, MandateForm } from './mandate.js';

const RUNS = 100;
const MINUTE_MS = 60_000;
const SECOND = 1000;

const all: Confirmations = {
  action: true,
  counterparty: true,
  maxDurationMinutes: true,
  notBefore: true,
  notAfter: true,
  unboundAgent: true,
};

async function newAgentDid() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as PublicJwk);
  if (!r.ok) throw new Error('did');
  return r.value;
}

// One Owner key, reused by every run to keep the suite fast.
const ownerKey = await generateProtectedKey('policy');
const ownerDid = ownerDidFromJwk(ownerKey.publicJwk);

/** `grantSteps` lets a run hand out a grant that cannot sign every step, to force a signature failure. */
async function setup(now: number, grantSteps: GrantSteps = ['challenge', 'mandate']) {
  const store = new MemoryKeyStore();
  const passkey: PasskeyRecord = { credentialId: new Uint8Array([1]), rpId: 'wallet.test', mode: 'policy', prfSupported: false };
  await store.createOwnerIfAbsent(
    { mode: 'policy', privateKey: ownerKey.privateKey, publicJwk: ownerKey.publicJwk, did: ownerDid, createdAt: now },
    passkey,
  );
  const ledger = new GrantLedger();
  const calls = { gate: 0 };
  const gate: UnlockGate = {
    mode: async () => 'policy',
    request: async () => {
      calls.gate += 1;
      return { ok: true, grant: ledger.mint(grantSteps, now) };
    },
  };
  const deps: SigningDeps = { gate, ledger, store, clock: () => now };
  const received = await receiveChallenge(
    { nonce: 'nonce-1', audience: 'clinic', purpose: 'book', expiresAt: now + MINUTE_MS },
    deps,
  );
  if (!received.ok) throw new Error('challenge');
  return { deps, store, calls, challenge: received.value };
}

// Whole seconds between 2001 and ~2100, the range of realistic wallet clocks.
const clockArb = fc.integer({ min: 1_000_000_000, max: 4_100_000_000 }).map((s) => s * SECOND);
const textArb = fc.string({ minLength: 1, maxLength: 20 });

/** A valid form relative to `now`: duration 1..1440, notAfter > max(notBefore, now). */
const validFormArb = (now: number): fc.Arbitrary<ActionMandateForm> =>
  fc
    .record({
      action: textArb,
      counterparty: textArb,
      maxDurationMinutes: fc.integer({ min: 1, max: 1440 }),
      notBeforeOffset: fc.integer({ min: -1_000_000, max: 1_000_000 }),
      spanSeconds: fc.integer({ min: 1, max: 2_000_000 }),
    })
    .map((f) => {
      const notBefore = Math.max(SECOND, now + f.notBeforeOffset * SECOND);
      const notAfter = Math.max(notBefore, now) + f.spanSeconds * SECOND;
      return {
        action: f.action,
        counterparty: f.counterparty,
        maxDurationMinutes: f.maxDurationMinutes,
        notBefore,
        notAfter,
      };
    });

type Invalid = { form: ActionMandateForm; field: 'maxDurationMinutes' | 'notAfter' };

const invalidFormArb = (now: number): fc.Arbitrary<Invalid> =>
  fc.oneof(
    validFormArb(now).chain((f) =>
      fc
        .oneof(
          fc.integer({ min: -1000, max: 0 }),
          fc.integer({ min: 1441, max: 100_000 }),
          fc.double({ min: 1.01, max: 1439.9, noNaN: true }).filter((d) => !Number.isInteger(d)),
        )
        .map((d): Invalid => ({ form: { ...f, maxDurationMinutes: d }, field: 'maxDurationMinutes' })),
    ),
    // notAfter <= notBefore
    validFormArb(now).chain((f) =>
      fc.integer({ min: 0, max: 1_000_000 }).map((back): Invalid => ({
        form: { ...f, notAfter: Math.max(SECOND, f.notBefore - back * SECOND) },
        field: 'notAfter',
      })),
    ),
    // notAfter <= now
    validFormArb(now).chain((f) =>
      fc.integer({ min: 0, max: 1_000_000 }).map((back): Invalid => {
        const notAfter = Math.max(SECOND, now - back * SECOND);
        return { form: { ...f, notBefore: Math.max(SECOND, notAfter - SECOND), notAfter }, field: 'notAfter' };
      }),
    ),
  );

describe('Feature: wallet, Property 10: Mandate never outlives its not-after date', () => {
  it('a valid form yields a mandate expiring at most at notAfter that authorizes nothing outside its limits', async () => {
    await fc.assert(
      fc.asyncProperty(
        clockArb.chain((now) => fc.tuple(fc.constant(now), validFormArb(now))),
        fc.record({
          sameAction: fc.boolean(),
          sameCounterparty: fc.boolean(),
          startOffset: fc.integer({ min: -3_000_000, max: 4_000_000 }),
          duration: fc.integer({ min: 0, max: 2000 }),
        }),
        async ([now, form], req) => {
          const { deps, store, challenge } = await setup(now);
          const agent = await newAgentDid();
          const r = await approveChallengeWithMandate(
            { challenge, agentDid: agent, limits: form, confirmations: all },
            deps,
          );
          expect(r.ok).toBe(true);
          if (!r.ok) return;
          const { mandate } = r.value;
          expect(mandate.expiresAt).toBeLessThanOrEqual(form.notAfter);
          expect(mandate.agentDid).toBe(agent);
          expect(await store.listMandates()).toEqual([mandate]);

          // The credential verifies now and is expired once the not-after date has passed.
          const live = await verifyMandate({ credential: mandate.credential, revocations: { ids: [] } }, { clock: () => now });
          expect(live.ok).toBe(true);
          const late = await verifyMandate(
            { credential: mandate.credential, revocations: { ids: [] } },
            { clock: () => form.notAfter + 2 * SECOND },
          );
          expect(late.ok).toBe(false);

          // authorize allows exactly the actions inside the limits.
          const start = now + req.startOffset * SECOND;
          const request = {
            action: req.sameAction ? form.action : `${form.action}-x`,
            counterparty: req.sameCounterparty ? form.counterparty : `${form.counterparty}-x`,
            start,
            durationMinutes: req.duration,
          };
          const inside =
            req.sameAction &&
            req.sameCounterparty &&
            req.duration >= 1 &&
            req.duration <= form.maxDurationMinutes &&
            start >= form.notBefore &&
            start + req.duration * MINUTE_MS <= form.notAfter;
          expect(authorize(request, mandate.limits).ok).toBe(inside);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('an invalid form issues no credential, never asks the gate and keeps the challenge pending', async () => {
    await fc.assert(
      fc.asyncProperty(
        clockArb.chain((now) => fc.tuple(fc.constant(now), invalidFormArb(now))),
        async ([now, bad]) => {
          const v = validateMandateForm(bad.form, now);
          expect(!v.ok && v.error.fields).toContain(bad.field);

          const { deps, store, calls, challenge } = await setup(now);
          const r = await approveChallengeWithMandate(
            { challenge, agentDid: await newAgentDid(), limits: bad.form, confirmations: all },
            deps,
          );
          expect(r.ok).toBe(false);
          if (!r.ok) expect(r.error.code).toBe('invalid_form');
          expect(calls.gate).toBe(0);
          expect(await store.listMandates()).toEqual([]);
          expect((await store.getChallenge(challenge.nonce))?.state).toBe('pending');
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('a failed challenge or mandate signature releases no response and stores no mandate', async () => {
    await fc.assert(
      fc.asyncProperty(
        clockArb.chain((now) => fc.tuple(fc.constant(now), validFormArb(now))),
        // A grant without the 'challenge' step fails the first signature; a grant without 'mandate' fails the second.
        fc.constantFrom<GrantSteps>(['proof'], ['mandate'] as unknown as GrantSteps, ['challenge']),
        async ([now, form], steps) => {
          const { deps, store, challenge } = await setup(now, steps);
          const r = await approveChallengeWithMandate(
            { challenge, agentDid: await newAgentDid(), limits: form, confirmations: all },
            deps,
          );
          expect(r.ok).toBe(false);
          expect(await store.listMandates()).toEqual([]);
          expect((await store.getChallenge(challenge.nonce))?.state).toBe('pending');
          expect(await store.listActivity()).toEqual([]);
        },
      ),
      { numRuns: RUNS },
    );
  });
});
