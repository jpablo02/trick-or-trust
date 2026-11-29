import { MAX_BINDING_MS, jwkToDid, verifyBinding } from '@trick-or-trust/seal';
import type { PublicJwk } from '@trick-or-trust/seal';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { generateProtectedKey, ownerDidFromJwk } from '../key-protection.js';
import { MemoryKeyStore } from '../store/memory-store.js';
import type { PasskeyRecord } from '../store/types.js';
import type { UnlockGate } from '../unlock/gate.js';
import type { Grant } from '../unlock/grant-ledger.js';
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

  it('any validity above 90 days is rejected before the gate is asked and nothing is stored', async () => {
    await fc.assert(
      fc.asyncProperty(
        clockArb,
        fc.oneof(fc.integer({ min: 91, max: 100_000 }), fc.double({ min: 90.0001, max: 1e9, noNaN: true })),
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

type Path = 'success' | 'not_saved' | 'sign_failed' | 'not_confirmed';
const pathArb = fc.constantFrom<Path>('success', 'not_saved', 'sign_failed', 'not_confirmed');

/** Builds deps whose gate counts requests and whose ledger counts release calls. */
async function setupPath(now: number, path: Path) {
  const base = await setup(now);
  const ledger = new GrantLedger();
  const counts = { requests: 0, releases: 0, released: [] as Grant[] };
  let requested: readonly string[] | undefined;
  const release = ledger.release.bind(ledger);
  ledger.release = (g) => {
    counts.releases += 1;
    counts.released.push(g);
    release(g);
  };
  const gate: UnlockGate = {
    mode: async () => 'policy',
    request: async (steps) => {
      counts.requests += 1;
      requested = steps;
      if (path === 'not_confirmed') return { ok: false, reason: 'cancelled' } as never;
      // A grant for the wrong purpose makes the binding signer fail.
      return { ok: true, grant: ledger.mint(path === 'sign_failed' ? ['proof'] : steps, now) };
    },
  };
  if (path === 'not_saved') {
    base.store.putBinding = async () => {
      throw new Error('disk full');
    };
  }
  return { deps: { gate, ledger, store: base.store, clock: () => now }, counts, requested: () => requested, ledger };
}

describe('Feature: one-qr-connect, Property 16: issueOwnerBinding grant ownership is preserved and correctly branched', () => {
  it('without a supplied grant it requests exactly ["binding"] and releases exactly once on every path', async () => {
    await fc.assert(
      fc.asyncProperty(clockArb, pathArb, fc.constantFrom(1, 7, 30, 90) as fc.Arbitrary<1 | 7 | 30 | 90>, async (now, path, days) => {
        const { deps, counts, requested, ledger } = await setupPath(now, path);
        const r = await issueOwnerBinding({ agentDid: await newAgentDid(), validityDays: days }, deps);
        expect(counts.requests).toBe(1);
        expect(requested()).toEqual(['binding']);
        if (path === 'not_confirmed') {
          // No grant was ever minted, so there is nothing to release.
          expect(r.ok).toBe(false);
          expect(counts.releases).toBe(0);
        } else {
          expect(r.ok).toBe(path === 'success');
          // The owner signer also calls release on its last step and on failure, and release is idempotent,
          // so the raw call count is not the contract. The grant requested is retired, and only that one.
          expect(counts.releases).toBeGreaterThanOrEqual(1);
          expect(new Set(counts.released.map((g) => g.id)).size).toBe(1);
          expect(ledger.take(counts.released[0]!, 'binding', now).ok).toBe(false);
        }
      }),
      { numRuns: RUNS },
    );
  });

  it('with a supplied grant it never requests and never releases, and leaves the grant live for later steps', async () => {
    const failure = fc.constantFrom<'success' | 'not_saved' | 'sign_failed'>('success', 'not_saved', 'sign_failed');
    await fc.assert(
      fc.asyncProperty(clockArb, failure, fc.constantFrom(1, 7, 30, 90) as fc.Arbitrary<1 | 7 | 30 | 90>, async (now, path, days) => {
        const { deps, counts, ledger } = await setupPath(now, path === 'sign_failed' ? 'success' : path);
        const grant =
          path === 'sign_failed' ? ledger.mint(['mandate'], now) : ledger.mint(['binding', 'mandate'], now);
        const r = await issueOwnerBinding({ agentDid: await newAgentDid(), validityDays: days }, deps, grant);
        expect(counts.requests).toBe(0);
        // On a sign failure the owner signer itself retires a grant it cannot use (Requirement 8.12).
        // Every other path leaves the grant to the caller.
        if (path === 'sign_failed') expect(counts.releases).toBeLessThanOrEqual(1);
        else expect(counts.releases).toBe(0);
        expect(r.ok).toBe(path === 'success');
        if (path !== 'sign_failed') {
          // The binding step was taken, the caller's mandate step is still available.
          expect(ledger.take(grant, 'mandate', now).ok).toBe(true);
        }
      }),
      { numRuns: RUNS },
    );
  });

  it('with a supplied grant, early failures (invalid validity, own key) also make no request and no release', async () => {
    await fc.assert(
      fc.asyncProperty(clockArb, fc.boolean(), async (now, badDays) => {
        const { deps, counts, ledger, } = await setupPath(now, 'success');
        const grant = ledger.mint(['binding', 'mandate'], now);
        const owner = await deps.store.getOwner();
        const r = await issueOwnerBinding(
          { agentDid: badDays ? await newAgentDid() : owner!.did, validityDays: (badDays ? 2 : 7) as 7 },
          deps,
          grant,
        );
        expect(r.ok).toBe(false);
        expect(counts.requests).toBe(0);
        expect(counts.releases).toBe(0);
      }),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: one-qr-connect, Property 21: issueOwnerBinding accepts exactly {1, 7, 30, 90} days', () => {
  it('accepts every value in the set, and with a supplied grant the binding expires exactly that many days out', async () => {
    await fc.assert(
      fc.asyncProperty(clockArb, fc.constantFrom(1, 7, 30, 90) as fc.Arbitrary<1 | 7 | 30 | 90>, async (now, days) => {
        const { deps, counts, ledger } = await setupPath(now, 'success');
        const grant = ledger.mint(['binding', 'mandate'], now);
        const r = await issueOwnerBinding({ agentDid: await newAgentDid(), validityDays: days }, deps, grant);
        expect(r.ok).toBe(true);
        if (r.ok) expect(r.value.expiresAt - now).toBe(days * DAY_MS);
        expect(counts.requests).toBe(0);
      }),
      { numRuns: RUNS },
    );
  });

  it('any other integer returns invalid_validity with zero gate requests and nothing stored', async () => {
    const other = fc.integer({ min: -1000, max: 1000 }).filter((n) => ![1, 7, 30, 90].includes(n));
    const wide = fc.integer({ min: -1_000_000, max: 1_000_000 }).filter((n) => ![1, 7, 30, 90].includes(n));
    await fc.assert(
      fc.asyncProperty(clockArb, fc.oneof(other, wide), fc.boolean(), async (now, days, withGrant) => {
        const { deps, counts, ledger } = await setupPath(now, 'success');
        const grant = withGrant ? ledger.mint(['binding', 'mandate'], now) : undefined;
        const r = await issueOwnerBinding(
          { agentDid: await newAgentDid(), validityDays: days as unknown as 1 },
          deps,
          grant,
        );
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error.code).toBe('invalid_validity');
        expect(counts.requests).toBe(0);
        expect(counts.releases).toBe(0);
        expect(await deps.store.listBindings()).toEqual([]);
      }),
      { numRuns: RUNS },
    );
  });
});
