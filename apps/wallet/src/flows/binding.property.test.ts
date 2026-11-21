import { MAX_BINDING_MS, jwkToDid, verifyBinding } from '@trick-or-trust/seal';
import type { PublicJwk } from '@trick-or-trust/seal';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { generateProtectedKey, ownerDidFromJwk } from '../key-protection.js';
import { MemoryKeyStore } from '../store/memory-store.js';
import type { PasskeyRecord } from '../store/types.js';
import type { UnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import { issueOwnerBinding } from './binding.js';

const RUNS = 100;
const DAY_MS = 86_400_000;

async function newAgentDid() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as PublicJwk);
  if (!r.ok) throw new Error('did');
  return r.value;
}

async function setup(now: number) {
  const store = new MemoryKeyStore();
  const key = await generateProtectedKey('policy');
  const did = ownerDidFromJwk(key.publicJwk);
  const passkey: PasskeyRecord = {
    credentialId: new Uint8Array([1]),
    rpId: 'wallet.test',
    mode: 'policy',
    prfSupported: false,
  };
  await store.createOwnerIfAbsent(
    { mode: 'policy', privateKey: key.privateKey, publicJwk: key.publicJwk, did, createdAt: now },
    passkey,
  );
  const ledger = new GrantLedger();
  const calls = { gate: 0 };
  const gate: UnlockGate = {
    mode: async () => 'policy',
    request: async (steps) => {
      calls.gate += 1;
      return { ok: true, grant: ledger.mint(steps, now) };
    },
  };
  return { deps: { gate, ledger, store, clock: () => now }, store, calls };
}

// Whole seconds between 2001 and ~2100, the range of realistic wallet clocks.
const clockArb = fc.integer({ min: 1_000_000_000, max: 4_100_000_000 }).map((s) => s * 1000);

describe('Feature: wallet, Property 9: Binding expiry never exceeds 30 days', () => {
  it('every offered validity yields a verifiable binding expiring within 30 days', async () => {
    await fc.assert(
      fc.asyncProperty(clockArb, fc.constantFrom(1, 7, 30) as fc.Arbitrary<1 | 7 | 30>, async (now, days) => {
        const { deps, store } = await setup(now);
        const agent = await newAgentDid();
        const r = await issueOwnerBinding({ agentDid: agent, validityDays: days }, deps);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.value.agentDid).toBe(agent);
        expect(r.value.expiresAt - now).toBeLessThanOrEqual(MAX_BINDING_MS);
        expect(r.value.expiresAt - now).toBe(days * DAY_MS);
        expect(await store.listBindings()).toEqual([r.value]);
        const v = await verifyBinding({ credential: r.value.credential, revocations: { ids: [] } }, { clock: () => now });
        expect(v.ok).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });

  it('any validity above 30 days is rejected before the gate is asked and nothing is stored', async () => {
    await fc.assert(
      fc.asyncProperty(
        clockArb,
        fc.oneof(fc.integer({ min: 31, max: 100_000 }), fc.double({ min: 30.0001, max: 1e9, noNaN: true })),
        async (now, days) => {
          const { deps, store, calls } = await setup(now);
          const r = await issueOwnerBinding(
            { agentDid: await newAgentDid(), validityDays: days as unknown as 1 | 7 | 30 },
            deps,
          );
          expect(r.ok).toBe(false);
          if (!r.ok) expect(r.error.code).toBe('invalid_validity');
          expect(calls.gate).toBe(0);
          expect(await store.listBindings()).toEqual([]);
        },
      ),
      { numRuns: RUNS },
    );
  });
});
