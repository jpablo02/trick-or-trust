import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { jwkToDid } from './did.js';
import { createPresentation, verifyPresentation } from './presentation.js';
import { emptyRevocationList, revoke } from './revocation.js';
import { issueCredential } from './sdjwt.js';
import { FakeClock, SpyNonceStore, ThrowingNonceStore } from './testing/doubles.js';
import type { PrivateJwk, PublicJwk } from './types.js';

async function newKey(): Promise<{ priv: PrivateJwk; pub: PublicJwk; did: string }> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  const priv = { kty: 'EC', crv: 'P-256', x: jwk.x!, y: jwk.y!, d: jwk.d! } as PrivateJwk;
  const pub: PublicJwk = { kty: 'EC', crv: 'P-256', x: priv.x, y: priv.y };
  const did = jwkToDid(pub);
  if (!did.ok) throw new Error('did');
  return { priv, pub, did: did.value };
}

const NOW = 1_800_000_000_000;
const AUD = 'clinic';
const NONCE = 'nonce-1';

describe('presentation', () => {
  let owner: Awaited<ReturnType<typeof newKey>>;
  let agent: Awaited<ReturnType<typeof newKey>>;
  let other: Awaited<ReturnType<typeof newKey>>;
  let credential: string;
  let id: string;
  const clock = new FakeClock(NOW);

  const create = (over: Record<string, unknown> = {}, holder = () => agent.priv) =>
    createPresentation(
      { holderKey: holder(), credential, claims: ['name'], nonce: NONCE, audience: AUD, ...over } as never,
      { clock: clock.clock },
    );
  const verify = (presentation: string, store = new SpyNonceStore(), over: Record<string, unknown> = {}) =>
    verifyPresentation(
      { presentation, expectedAudience: AUD, expectedNonce: NONCE, revocations: emptyRevocationList(), ...over },
      { clock: clock.clock, nonceStore: store },
    );

  beforeAll(async () => {
    owner = await newKey();
    agent = await newKey();
    other = await newKey();
    const issued = await issueCredential({
      issuerKey: owner.priv,
      vct: 'urn:trickortrust:binding:1',
      iss: owner.did,
      sub: agent.did,
      issuedAt: NOW,
      expiresAt: NOW + 3_600_000,
      cnf: agent.pub,
      claims: { name: 'Ada', email: 'ada@example.com' },
      disclosable: ['name', 'email'],
    });
    credential = issued.credential;
    id = issued.id;
  });

  it('discloses only chosen claims and consumes the nonce once', async () => {
    const p = await create();
    if (!p.ok) throw new Error(p.reason);
    const store = new SpyNonceStore();
    const out = await verify(p.value.presentation, store);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.claims['name']).toBe('Ada');
    expect('email' in out.value.claims).toBe(false);
    expect(store.consumed).toEqual([NONCE]);
    expect(await verify(p.value.presentation, store)).toEqual({ ok: false, reason: 'nonce_reused' });
  });

  it('accepts zero claims and rejects unknown or too many claims', async () => {
    const none = await create({ claims: [] });
    expect(none.ok).toBe(true);
    expect(await create({ claims: ['nope'] })).toEqual({ ok: false, reason: 'claim_not_found' });
    const many = Array.from({ length: 51 }, (_, i) => `c${i}`);
    expect(await create({ claims: many })).toEqual({ ok: false, reason: 'invalid_input' });
  });

  it('rejects a KB-JWT signed by another key without consuming the nonce', async () => {
    const p = await create({}, () => other.priv);
    if (!p.ok) throw new Error(p.reason);
    const store = new SpyNonceStore();
    expect(await verify(p.value.presentation, store)).toEqual({ ok: false, reason: 'key_binding_mismatch' });
    expect(store.untouched).toBe(true);
  });

  it('rejects wrong audience, wrong nonce and a stale iat without consuming', async () => {
    const p = await create();
    if (!p.ok) throw new Error(p.reason);
    const store = new SpyNonceStore();
    expect(await verify(p.value.presentation, store, { expectedAudience: 'x' })).toEqual({
      ok: false,
      reason: 'audience_mismatch',
    });
    expect(await verify(p.value.presentation, store, { expectedNonce: 'x' })).toEqual({
      ok: false,
      reason: 'nonce_mismatch',
    });
    clock.set(NOW + 301_000);
    expect(await verify(p.value.presentation, store)).toEqual({ ok: false, reason: 'expired' });
    clock.set(NOW - 61_000);
    expect(await verify(p.value.presentation, store)).toEqual({ ok: false, reason: 'expired' });
    clock.set(NOW);
    expect(store.untouched).toBe(true);
  });

  it('rejects a presentation without KB-JWT', async () => {
    const withoutKb = credential.slice(0, credential.lastIndexOf('~') + 1);
    expect(await verify(withoutKb)).toEqual({ ok: false, reason: 'key_binding_missing' });
  });

  it('rejects revoked, unavailable revocation list and unavailable store', async () => {
    const p = await create();
    if (!p.ok) throw new Error(p.reason);
    const revoked = revoke(emptyRevocationList(), id);
    if (!revoked.ok) throw new Error('revoke');
    const store = new SpyNonceStore();
    expect(await verify(p.value.presentation, store, { revocations: revoked.value })).toEqual({
      ok: false,
      reason: 'revoked',
    });
    expect(await verify(p.value.presentation, store, { revocations: undefined })).toEqual({
      ok: false,
      reason: 'revocation_unavailable',
    });
    expect(store.untouched).toBe(true);
    expect(await verify(p.value.presentation, new ThrowingNonceStore() as never)).toEqual({
      ok: false,
      reason: 'store_unavailable',
    });
  });

  it('rejects an issuer signature that does not match the issuer did, without consuming', async () => {
    const forged = await issueCredential({
      issuerKey: other.priv,
      vct: 'urn:trickortrust:binding:1',
      iss: owner.did,
      sub: agent.did,
      issuedAt: NOW,
      expiresAt: NOW + 3_600_000,
      cnf: agent.pub,
      claims: { name: 'Eve' },
      disclosable: ['name'],
    });
    const p = await create({ credential: forged.credential });
    if (!p.ok) throw new Error(p.reason);
    const store = new SpyNonceStore();
    expect(await verify(p.value.presentation, store)).toEqual({ ok: false, reason: 'invalid_signature' });
    expect(store.untouched).toBe(true);
  });

  it('rejects an expired credential', async () => {
    const p = await create();
    if (!p.ok) throw new Error(p.reason);
    const late = new FakeClock(NOW + 3_600_000);
    // iat window would fail first; build a fresh presentation at the late time.
    const q = await createPresentation(
      { holderKey: agent.priv, credential, claims: [], nonce: NONCE, audience: AUD },
      { clock: late.clock },
    );
    if (!q.ok) throw new Error(q.reason);
    const out = await verifyPresentation(
      { presentation: q.value.presentation, expectedAudience: AUD, expectedNonce: NONCE, revocations: emptyRevocationList() },
      { clock: late.clock, nonceStore: new SpyNonceStore() },
    );
    expect(out).toEqual({ ok: false, reason: 'expired' });
  });
});
