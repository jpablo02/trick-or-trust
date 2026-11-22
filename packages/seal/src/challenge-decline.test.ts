import { base64url, decodeProtectedHeader } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  CHALLENGE_DECLINE_JWS_TYP,
  createChallenge,
  signChallenge,
  signChallengeDecline,
  verifyChallengeDecline,
  verifyChallengeResponse,
} from './challenge.js';
import { InMemoryNonceStore } from './nonce-store.js';
import { arbKeyPair, initKeyPool, type KeyPair } from './testing/arbitraries.js';
import fc from 'fast-check';
import type { Challenge } from './types.js';

const NOW = 1_800_000_000_000;

function mk(over: Partial<{ audience: string; purpose: string }> = {}): Challenge {
  const c = createChallenge(
    { audience: 'owner', purpose: 'approve', lifetimeSeconds: 60, ...over },
    { clock: () => NOW },
  );
  if (!c.ok) throw new Error('create');
  return c.value;
}

describe('challenge decline', () => {
  let owner: KeyPair;
  let other: KeyPair;

  beforeAll(async () => {
    await initKeyPool();
    const keys = fc.sample(arbKeyPair, 20);
    const first = keys[0];
    const second = keys.find((k) => JSON.stringify(k.publicJwk) !== JSON.stringify(first?.publicJwk));
    if (first === undefined || second === undefined) throw new Error('keys');
    owner = first;
    other = second;
  });

  const sign = async (c: Challenge, key = owner): Promise<string> => {
    const r = await signChallengeDecline({ ownerKey: key.privateJwk, challenge: c });
    if (!r.ok) throw new Error('sign');
    return r.value.jws;
  };
  const verify = (jws: string, c: Challenge, key = owner, now = NOW + 1, store = new InMemoryNonceStore()) =>
    verifyChallengeDecline(
      { response: { jws }, challenge: c, ownerKey: key.publicJwk },
      { clock: () => now, nonceStore: store },
    );

  it('writes the decline typ and the exact payload', async () => {
    const c = mk();
    const jws = await sign(c);
    expect(CHALLENGE_DECLINE_JWS_TYP).toBe('ttt-challenge-decline+jws');
    expect(decodeProtectedHeader(jws).typ).toBe('ttt-challenge-decline+jws');
    const payload = new TextDecoder().decode(base64url.decode(jws.split('.')[1] ?? ''));
    expect(payload).toBe(
      JSON.stringify({ nonce: c.nonce, aud: 'owner', purpose: 'approve', decision: 'decline' }),
    );
  });

  it('signs and verifies a decline', async () => {
    const c = mk();
    expect(await verify(await sign(c), c)).toEqual({ ok: true, value: { nonce: c.nonce } });
  });

  it('rejects an expired challenge', async () => {
    const c = mk();
    expect(await verify(await sign(c), c, owner, c.expiresAt)).toEqual({ ok: false, reason: 'expired' });
  });

  it('rejects a wrong nonce and a wrong audience', async () => {
    const c = mk();
    const jws = await sign(c);
    expect(await verify(jws, mk())).toEqual({ ok: false, reason: 'nonce_mismatch' });
    expect(await verify(jws, { ...c, audience: 'someone' })).toEqual({
      ok: false,
      reason: 'challenge_mismatch',
    });
    expect(await verify(jws, { ...c, purpose: 'other' })).toEqual({
      ok: false,
      reason: 'challenge_mismatch',
    });
  });

  it('rejects a wrong key', async () => {
    const c = mk();
    const r = await verify(await sign(c), c, other);
    expect(r.ok).toBe(false);
  });

  it('rejects a reused nonce on the second verify', async () => {
    const c = mk();
    const jws = await sign(c);
    const store = new InMemoryNonceStore();
    expect((await verify(jws, c, owner, NOW + 1, store)).ok).toBe(true);
    expect(await verify(jws, c, owner, NOW + 1, store)).toEqual({ ok: false, reason: 'nonce_reused' });
  });

  it('rejects unsigned and malformed input without throwing', async () => {
    const c = mk();
    const unsigned = `${base64url.encode('{"alg":"none","typ":"ttt-challenge-decline+jws"}')}.${base64url.encode(
      JSON.stringify({ nonce: c.nonce, aud: 'owner', purpose: 'approve', decision: 'decline' }),
    )}.`;
    for (const jws of ['', 'x', 'a.b', 'a.b.c', unsigned]) {
      expect((await verify(jws, c)).ok).toBe(false);
    }
    const r = await verifyChallengeDecline(
      { response: {} as never, challenge: c, ownerKey: owner.publicJwk },
      { clock: () => NOW, nonceStore: new InMemoryNonceStore() },
    );
    expect(r).toEqual({ ok: false, reason: 'invalid_input' });
  });

  it('keeps declines and approvals apart', async () => {
    const c = mk();
    const decline = await sign(c);
    const approval = await signChallenge({ ownerKey: owner.privateJwk, challenge: c });
    if (!approval.ok) throw new Error('sign');
    const ctx = { clock: () => NOW + 1, nonceStore: new InMemoryNonceStore() };
    expect(
      (await verifyChallengeResponse({ response: { jws: decline }, challenge: c, ownerKey: owner.publicJwk }, ctx)).ok,
    ).toBe(false);
    expect((await verify(approval.value.jws, c)).ok).toBe(false);
  });
});
