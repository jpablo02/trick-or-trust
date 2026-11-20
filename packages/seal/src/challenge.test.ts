import { exportJWK, generateKeyPair, base64url } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { createChallenge, signChallenge, verifyChallengeResponse } from './challenge.js';
import { InMemoryNonceStore } from './nonce-store.js';
import type { Challenge, NonceStore, PrivateJwk, PublicJwk } from './types.js';

const NOW = 1_800_000_000_000;
const make = (over: Record<string, unknown> = {}) =>
  createChallenge({ audience: 'owner', purpose: 'approve', lifetimeSeconds: 60, ...over } as never, {
    clock: () => NOW,
  });

describe('challenge', () => {
  let priv: PrivateJwk;
  let pub: PublicJwk;
  let other: PublicJwk;

  async function key() {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true });
    const j = await exportJWK(privateKey);
    const p = { kty: 'EC', crv: 'P-256', x: j.x!, y: j.y!, d: j.d! } as PrivateJwk;
    return { p, pub: { kty: 'EC', crv: 'P-256', x: p.x, y: p.y } as PublicJwk };
  }

  beforeAll(async () => {
    const a = await key();
    priv = a.p;
    pub = a.pub;
    other = (await key()).pub;
  });

  const challenge = (): Challenge => {
    const c = make();
    if (!c.ok) throw new Error('create');
    return c.value;
  };
  const verify = (
    response: { jws: string },
    c: Challenge,
    store: NonceStore,
    key: PublicJwk = pub,
    now = NOW,
  ) => verifyChallengeResponse({ response, challenge: c, ownerKey: key }, { clock: () => now, nonceStore: store });

  it('creates a challenge with a 16+ byte nonce and expiry', () => {
    const c = challenge();
    expect(base64url.decode(c.nonce).length).toBeGreaterThanOrEqual(16);
    expect(c.expiresAt).toBe(NOW + 60_000);
    expect(challenge().nonce).not.toBe(c.nonce);
  });

  it('rejects bad lifetime and bad text', () => {
    for (const l of [0, 301, 1.5, -1, NaN]) {
      expect(make({ lifetimeSeconds: l })).toEqual({ ok: false, reason: 'invalid_expiry' });
    }
    expect(make({ audience: '' })).toEqual({ ok: false, reason: 'invalid_input' });
    expect(make({ purpose: 'x'.repeat(257) })).toEqual({ ok: false, reason: 'invalid_input' });
    expect(make({ lifetimeSeconds: 300, audience: 'x'.repeat(256) }).ok).toBe(true);
  });

  it('round trips and then rejects replay', async () => {
    const c = challenge();
    const store = new InMemoryNonceStore();
    const r = await signChallenge({ ownerKey: priv, challenge: c });
    if (!r.ok) throw new Error('sign');
    expect(await verify(r.value, c, store)).toEqual({ ok: true, value: { nonce: c.nonce } });
    expect(await verify(r.value, c, store)).toEqual({ ok: false, reason: 'nonce_reused' });
  });

  it('rejects wrong key, expiry, nonce and audience without touching the store', async () => {
    const c = challenge();
    const r = await signChallenge({ ownerKey: priv, challenge: c });
    if (!r.ok) throw new Error('sign');
    let calls = 0;
    const store: NonceStore = { consume: async () => (calls++, 'consumed') };
    expect(await verify(r.value, c, store, other)).toEqual({ ok: false, reason: 'invalid_signature' });
    expect(await verify(r.value, c, store, pub, c.expiresAt)).toEqual({ ok: false, reason: 'expired' });
    expect(await verify(r.value, { ...c, nonce: 'AAAA' }, store)).toEqual({ ok: false, reason: 'nonce_mismatch' });
    expect(await verify(r.value, { ...c, audience: 'evil' }, store)).toEqual({ ok: false, reason: 'challenge_mismatch' });
    expect(await verify(r.value, { ...c, purpose: 'evil' }, store)).toEqual({ ok: false, reason: 'challenge_mismatch' });
    expect(calls).toBe(0);
  });

  it('returns store_unavailable when the store rejects', async () => {
    const c = challenge();
    const r = await signChallenge({ ownerKey: priv, challenge: c });
    if (!r.ok) throw new Error('sign');
    const store: NonceStore = { consume: () => Promise.reject(new Error('down')) };
    expect(await verify(r.value, c, store)).toEqual({ ok: false, reason: 'store_unavailable' });
  });
});
