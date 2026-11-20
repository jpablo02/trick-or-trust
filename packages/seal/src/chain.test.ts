import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { issueBinding } from './binding.js';
import { verifyChain, type VerifyChainArgs } from './chain.js';
import { jwkToDid } from './did.js';
import { issueMandate } from './mandate.js';
import { createPersonPresentation, issuePersonCredential } from './person.js';
import { createPresentation } from './presentation.js';
import { emptyRevocationList, revoke } from './revocation.js';
import { FakeClock, SpyNonceStore, ThrowingNonceStore } from './testing/doubles.js';
import type { MandateLimits, PrivateJwk, PublicJwk } from './types.js';

type Key = { priv: PrivateJwk; pub: PublicJwk; did: string };

async function newKey(): Promise<Key> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  const priv = { kty: 'EC', crv: 'P-256', x: jwk.x!, y: jwk.y!, d: jwk.d! } as PrivateJwk;
  const pub: PublicJwk = { kty: 'EC', crv: 'P-256', x: priv.x, y: priv.y };
  const did = jwkToDid(pub);
  if (!did.ok) throw new Error('did');
  return { priv, pub, did: did.value };
}

function must<T>(r: { ok: true; value: T } | { ok: false; reason: string }): T {
  if (!r.ok) throw new Error(r.reason);
  return r.value;
}

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const AUD = 'clinic';
const NONCE = 'chain-nonce';
const LIMITS: MandateLimits = {
  action: 'book',
  counterparty: 'clinic',
  maxDurationMinutes: 60,
  notBefore: NOW,
  notAfter: NOW + 24 * HOUR,
};

describe('verifyChain', () => {
  let registry: Key;
  let owner: Key;
  let agent: Key;
  let args: VerifyChainArgs;
  let bindingId: string;
  let mandateId: string;
  const clock = new FakeClock(NOW);
  const ctxOf = (store = new SpyNonceStore()) => ({ clock: clock.clock, nonceStore: store });

  beforeAll(async () => {
    registry = await newKey();
    owner = await newKey();
    agent = await newKey();
    const ic = { clock: () => NOW };
    const person = must(
      await issuePersonCredential(
        { registryKey: registry.priv, ownerDid: owner.did, claims: { name: 'Ada', email: 'a@b.c' }, expiresAt: NOW + 48 * HOUR },
        ic,
      ),
    );
    const personPresentation = must(await createPersonPresentation({ credential: person.credential })).presentation;
    const binding = must(await issueBinding({ ownerKey: owner.priv, agentDid: agent.did, expiresAt: NOW + 48 * HOUR }, ic));
    const mandate = must(
      await issueMandate({ ownerKey: owner.priv, agentDid: agent.did, limits: LIMITS, expiresAt: NOW + 12 * HOUR }, ic),
    );
    bindingId = binding.id;
    mandateId = mandate.id;
    const agentPresentation = must(
      await createPresentation(
        { holderKey: agent.priv, credential: mandate.credential, claims: [], nonce: NONCE, audience: AUD },
        ic,
      ),
    ).presentation;
    args = {
      personPresentation,
      binding: binding.credential,
      agentPresentation,
      registryKey: registry.pub,
      registryIssuer: registry.did,
      action: { action: 'book', counterparty: 'clinic', start: NOW + HOUR, durationMinutes: 30 },
      revocations: emptyRevocationList(),
      expectedAudience: AUD,
      expectedNonce: NONCE,
    };
  });

  it('accepts a valid chain, exposes only disclosed owner claims and consumes the nonce once', async () => {
    const store = new SpyNonceStore();
    const out = await verifyChain(args, ctxOf(store));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.ownerClaims).toEqual({ name: 'Ada' });
    expect(out.value.limits).toEqual(LIMITS);
    expect(store.consumed).toEqual([NONCE]);
    expect(await verifyChain(args, ctxOf(store))).toEqual({ ok: false, reason: 'nonce_reused' });
  });

  it('rejects an action outside the limits without consuming the nonce', async () => {
    const store = new SpyNonceStore();
    const out = await verifyChain({ ...args, action: { ...args.action, durationMinutes: 61 } }, ctxOf(store));
    expect(out).toEqual({ ok: false, reason: 'duration_exceeded' });
    expect(store.untouched).toBe(true);
  });

  it('rejects an action whose counterparty differs from the expected audience without consuming the nonce', async () => {
    for (const counterparty of ['other', 'Clinic', 'clinic ']) {
      const store = new SpyNonceStore();
      const out = await verifyChain({ ...args, action: { ...args.action, counterparty } }, ctxOf(store));
      expect(out).toEqual({ ok: false, reason: 'counterparty_not_allowed' });
      expect(store.untouched).toBe(true);
    }
  });

  it('fails with revoked when the binding is revoked, even though the mandate is intact', async () => {
    const revocations = must(revoke(emptyRevocationList(), bindingId));
    expect(await verifyChain({ ...args, revocations }, ctxOf())).toEqual({ ok: false, reason: 'revoked' });
  });

  it('fails with revoked when the mandate is revoked', async () => {
    const revocations = must(revoke(emptyRevocationList(), mandateId));
    expect(await verifyChain({ ...args, revocations }, ctxOf())).toEqual({ ok: false, reason: 'revoked' });
  });

  it('fails with chain_broken when the person is not the binding issuer', async () => {
    const stranger = await newKey();
    const ic = { clock: () => NOW };
    const person = must(
      await issuePersonCredential(
        { registryKey: registry.priv, ownerDid: stranger.did, claims: { name: 'Eve' }, expiresAt: NOW + 48 * HOUR },
        ic,
      ),
    );
    const personPresentation = must(await createPersonPresentation({ credential: person.credential })).presentation;
    expect(await verifyChain({ ...args, personPresentation }, ctxOf())).toEqual({ ok: false, reason: 'chain_broken' });
  });

  it('rejects an untrusted registry and an expired chain', async () => {
    const other = await newKey();
    expect(await verifyChain({ ...args, registryKey: other.pub }, ctxOf())).toEqual({
      ok: false,
      reason: 'invalid_signature',
    });
    const late = new FakeClock(NOW + 13 * HOUR);
    expect(await verifyChain(args, { clock: late.clock, nonceStore: new SpyNonceStore() })).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('fails closed on bad input, wrong audience, wrong nonce and an unavailable store', async () => {
    expect(await verifyChain({ ...args, binding: '' }, ctxOf())).toEqual({ ok: false, reason: 'invalid_input' });
    expect(await verifyChain(undefined as never, ctxOf())).toEqual({ ok: false, reason: 'invalid_input' });
    expect(await verifyChain({ ...args, expectedAudience: 'other' }, ctxOf())).toEqual({
      ok: false,
      reason: 'audience_mismatch',
    });
    expect(await verifyChain({ ...args, expectedNonce: 'other' }, ctxOf())).toEqual({
      ok: false,
      reason: 'nonce_mismatch',
    });
    expect(await verifyChain({ ...args, revocations: undefined }, ctxOf())).toEqual({
      ok: false,
      reason: 'revocation_unavailable',
    });
    const down = { clock: clock.clock, nonceStore: new ThrowingNonceStore() };
    expect(await verifyChain(args, down)).toEqual({ ok: false, reason: 'store_unavailable' });
  });
});
