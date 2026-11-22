// Preservation (Property 2 / 15), Seal part. Passes on unfixed code and must keep passing after the fix:
// the approval JWS format and `verifyChallengeResponse` results do not change.
// **Validates: Requirements 3.5**
import { base64url, decodeProtectedHeader } from 'jose';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { createChallenge, signChallenge, verifyChallengeResponse } from './challenge.js';
import { InMemoryNonceStore } from './nonce-store.js';
import { arbKeyPair, initKeyPool, type KeyPair } from './testing/arbitraries.js';
import type { Challenge } from './types.js';

const RUNS = 25;
const APPROVAL_TYP = 'ttt-challenge+jws';
const arbNow = fc.integer({ min: 1_700_000_000, max: 2_000_000_000 }).map((s) => s * 1000);
const arbText = fc.string({ minLength: 1, maxLength: 64 });
const arbLifetime = fc.integer({ min: 2, max: 300 });

function mk(now: number, audience: string, purpose: string, lifetimeSeconds: number): Challenge {
  const c = createChallenge({ audience, purpose, lifetimeSeconds }, { clock: () => now });
  if (!c.ok) throw new Error('createChallenge failed');
  return c.value;
}

async function sign(key: KeyPair, challenge: Challenge): Promise<string> {
  const r = await signChallenge({ ownerKey: key.privateJwk, challenge });
  if (!r.ok) throw new Error('signChallenge failed');
  return r.value.jws;
}

const verify = (jws: string, challenge: Challenge, key: KeyPair, now: number, store = new InMemoryNonceStore()) =>
  verifyChallengeResponse(
    { response: { jws }, challenge, ownerKey: key.publicJwk },
    { clock: () => now, nonceStore: store },
  );

describe('Preservation: approval signing and verification are unchanged', () => {
  beforeAll(async () => {
    await initKeyPool();
  });

  it('signChallenge writes typ ttt-challenge+jws and the payload { nonce, aud, purpose } only', async () => {
    await fc.assert(
      fc.asyncProperty(arbKeyPair, arbNow, arbText, arbText, arbLifetime, async (key, now, aud, purpose, life) => {
        const c = mk(now, aud, purpose, life);
        const jws = await sign(key, c);
        const header = decodeProtectedHeader(jws);
        expect(header.typ).toBe(APPROVAL_TYP);
        expect(header.alg).toBe('ES256');
        const payload = new TextDecoder().decode(base64url.decode(jws.split('.')[1] ?? ''));
        expect(payload).toBe(JSON.stringify({ nonce: c.nonce, aud, purpose }));
        expect(JSON.parse(payload)).not.toHaveProperty('decision');
      }),
      { numRuns: RUNS },
    );
  });

  it('verifyChallengeResponse accepts a fresh approval once and rejects its replay', async () => {
    await fc.assert(
      fc.asyncProperty(arbKeyPair, arbNow, arbText, arbText, arbLifetime, async (key, now, aud, purpose, life) => {
        const c = mk(now, aud, purpose, life);
        const jws = await sign(key, c);
        const store = new InMemoryNonceStore();
        const first = await verify(jws, c, key, now + 1, store);
        expect(first).toEqual({ ok: true, value: { nonce: c.nonce } });
        const second = await verify(jws, c, key, now + 1, store);
        expect(second.ok).toBe(false);
        if (!second.ok) expect(second.reason).toBe('nonce_reused');
      }),
      { numRuns: RUNS },
    );
  });

  it('rejects a response from another key, after expiry, for another nonce or for another audience', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbKeyPair,
        arbKeyPair,
        arbNow,
        arbText,
        arbText,
        arbLifetime,
        async (owner, other, now, aud, purpose, life) => {
          fc.pre(JSON.stringify(owner.publicJwk) !== JSON.stringify(other.publicJwk));
          const c = mk(now, aud, purpose, life);
          const jws = await sign(owner, c);

          const wrongKey = await verify(jws, c, other, now + 1);
          expect(wrongKey.ok).toBe(false);

          const late = await verify(jws, c, owner, c.expiresAt);
          expect(late.ok).toBe(false);
          if (!late.ok) expect(late.reason).toBe('expired');

          const otherNonce = mk(now, aud, purpose, life);
          const mismatch = await verify(jws, otherNonce, owner, now + 1);
          expect(mismatch.ok).toBe(false);
          if (!mismatch.ok) expect(mismatch.reason).toBe('nonce_mismatch');

          const otherAudience = await verify(jws, { ...c, audience: `${aud}x` }, owner, now + 1);
          expect(otherAudience.ok).toBe(false);
          if (!otherAudience.ok) expect(otherAudience.reason).toBe('challenge_mismatch');
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('rejects malformed input without throwing', async () => {
    const key = await arbKeyPairSample();
    const c = mk(1_700_000_000_000, 'a', 'p', 60);
    for (const jws of ['', 'x', 'a.b.c', 'a.b']) {
      const r = await verify(jws, c, key, 1_700_000_001_000);
      expect(r.ok).toBe(false);
    }
  });
});

async function arbKeyPairSample(): Promise<KeyPair> {
  const [sample] = fc.sample(arbKeyPair, 1);
  if (sample === undefined) throw new Error('no key');
  return sample;
}
