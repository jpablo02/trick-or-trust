import { encodeBindPayload } from '@trick-or-trust/guard/wire';
import { jwkToDid } from '@trick-or-trust/seal';
import type { PublicJwk } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { createHostGuardedFetch } from '../hosts.js';
import { generateProtectedKey, ownerDidFromJwk } from '../key-protection.js';
import { MemoryKeyStore } from '../store/memory-store.js';
import type { PasskeyRecord } from '../store/types.js';
import type { UnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import { deliverBinding, prepareBindOffer } from './bind-agent.js';
import type { BindOffer } from './bind-agent.js';
import { fetchRelayChallenge, postRelayResponse } from './relay.js';

// Feature: guard, Property 43: The Wallet contacts only allow-listed hosts
// **Validates: Requirements 17.2, 18.4**

const NOW = 1_700_000_000_000;
const CHALLENGE_ID = 'A'.repeat(43);
const OFFER_ID = 'B'.repeat(43);
const CHALLENGE = { nonce: 'n1', audience: 'did:jwk:abc', purpose: 'Write File x', expiresAt: NOW + 60_000 };

const label = fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/);
const origin = fc
  .tuple(label, label, fc.constantFrom('com', 'org', 'net', 'dev'), fc.option(fc.integer({ min: 1025, max: 65_535 }), { nil: undefined }))
  .map(([a, b, tld, port]) => `https://${a}.${b}.${tld}${port === undefined ? '' : `:${port}`}`);

/** A non-empty allow-list and one origin that is not on it. */
const scenario = fc
  .tuple(fc.uniqueArray(origin, { minLength: 1, maxLength: 4 }), origin)
  .filter(([allowed, other]) => !allowed.includes(other))
  .map(([allowed, other]) => ({ allowed, other }));

function guarded(allowed: readonly string[]) {
  const raw = vi.fn(async () => new Response(JSON.stringify({ challenge: CHALLENGE }), { status: 200 }));
  const fetchFn = createHostGuardedFetch(() => new Set(allowed), raw as unknown as typeof fetch, { timeoutMs: 1000 });
  return { raw, fetchFn };
}

async function ownerSetup() {
  const store = new MemoryKeyStore();
  const key = await generateProtectedKey('policy');
  const did = ownerDidFromJwk(key.publicJwk);
  const passkey: PasskeyRecord = { credentialId: new Uint8Array([1]), rpId: 'wallet.test', mode: 'policy', prfSupported: false };
  await store.createOwnerIfAbsent(
    { mode: 'policy', privateKey: key.privateKey, publicJwk: key.publicJwk, did, createdAt: NOW },
    passkey,
  );
  await store.replacePerson('https://registry.example', { id: 'p1', issuer: 'https://registry.example', name: 'Ada', expiresAt: NOW + 86_400_000, token: 't' });
  const ledger = new GrantLedger();
  const request = vi.fn(async (steps: Parameters<UnlockGate['request']>[0]) => ({ ok: true, grant: ledger.mint(steps, NOW) }) as const);
  const gate: UnlockGate = { mode: async () => 'policy', request };
  return { store, did, ledger, gate };
}

async function agentDid() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as PublicJwk);
  if (!r.ok) throw new Error('did');
  return r.value;
}

describe('Property 43: The Wallet contacts only allow-listed hosts', () => {
  it('relay GET to a non-listed origin sends no request and yields host_not_allowed', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async ({ allowed, other }) => {
        const { raw, fetchFn } = guarded(allowed);
        const r = await fetchRelayChallenge(fetchFn, other, CHALLENGE_ID);
        expect(r).toEqual({ ok: false, error: { code: 'host_not_allowed' } });
        expect(raw).not.toHaveBeenCalled();
      }),
      { numRuns: 100 },
    );
  });

  it('relay POST to a non-listed origin sends no request and yields host_not_allowed', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async ({ allowed, other }) => {
        const { raw, fetchFn } = guarded(allowed);
        const r = await postRelayResponse(fetchFn, other, CHALLENGE_ID, { jws: 'a.b.c' } as never);
        expect(r).toEqual({ ok: false, error: { code: 'host_not_allowed' } });
        expect(raw).not.toHaveBeenCalled();
      }),
      { numRuns: 100 },
    );
  });

  it('relay GET to a listed origin does reach the network (the guard is not a blanket block)', async () => {
    await fc.assert(
      fc.asyncProperty(scenario, async ({ allowed }) => {
        const { raw, fetchFn } = guarded(allowed);
        const target = allowed[0] as string;
        const r = await fetchRelayChallenge(fetchFn, target, CHALLENGE_ID);
        expect(r.ok).toBe(true);
        expect(raw).toHaveBeenCalledTimes(1);
        expect((raw.mock.calls[0] as unknown as [string])[0].startsWith(`${target}/`)).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it('a bind offer for a non-listed origin is refused and bind delivery sends no request', async () => {
    const s = await ownerSetup();
    const agent = await agentDid();
    await fc.assert(
      fc.asyncProperty(scenario, async ({ allowed, other }) => {
        const payload = encodeBindPayload({ did: agent, relay: other, id: OFFER_ID });
        expect(prepareBindOffer(payload, new Set(allowed), s.did, true)).toEqual({ ok: false, error: 'host_not_allowed' });

        const { raw, fetchFn } = guarded(allowed);
        const offer: BindOffer = { agentDid: agent, relayOrigin: other, offerId: OFFER_ID, ownerDid: s.did, validityDays: 30 };
        const recordDelivered = vi.fn();
        const r = await deliverBinding(offer, { ...s, clock: () => NOW, fetch: fetchFn, recordDelivered });
        expect(r).toEqual({ ok: false, error: { code: 'host_not_allowed' } });
        expect(raw).not.toHaveBeenCalled();
        expect(recordDelivered).not.toHaveBeenCalled();
      }),
      { numRuns: 100 },
    );
  });
});
