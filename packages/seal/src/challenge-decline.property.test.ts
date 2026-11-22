// Property 13: a decline and an approval cannot be confused.
// **Validates: Requirements 2.7, 2.9, 3.5**
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  CHALLENGE_DECLINE_JWS_TYP,
  CHALLENGE_JWS_TYP,
  createChallenge,
  signChallenge,
  signChallengeDecline,
  verifyChallengeDecline,
  verifyChallengeResponse,
} from './challenge.js';
import { signJws } from './jws.js';
import { InMemoryNonceStore } from './nonce-store.js';
import { arbKeyPair, initKeyPool, type KeyPair } from './testing/arbitraries.js';
import type { Challenge } from './types.js';

const RUNS = 25;
const arbNow = fc.integer({ min: 1_700_000_000, max: 2_000_000_000 }).map((s) => s * 1000);
const arbText = fc.string({ minLength: 1, maxLength: 64 });
const arbLifetime = fc.integer({ min: 2, max: 300 });

function mk(now: number, audience: string, purpose: string, lifetimeSeconds: number): Challenge {
  const c = createChallenge({ audience, purpose, lifetimeSeconds }, { clock: () => now });
  if (!c.ok) throw new Error('createChallenge failed');
  return c.value;
}

const ctxAt = (now: number, store = new InMemoryNonceStore()) => ({ clock: () => now, nonceStore: store });
const asApproval = (jws: string, c: Challenge, key: KeyPair, now: number, store?: InMemoryNonceStore) =>
  verifyChallengeResponse({ response: { jws }, challenge: c, ownerKey: key.publicJwk }, ctxAt(now, store));
const asDecline = (jws: string, c: Challenge, key: KeyPair, now: number, store?: InMemoryNonceStore) =>
  verifyChallengeDecline({ response: { jws }, challenge: c, ownerKey: key.publicJwk }, ctxAt(now, store));

async function mixed(key: KeyPair, c: Challenge, typ: string, decision?: string): Promise<string> {
  const body: Record<string, unknown> = { nonce: c.nonce, aud: c.audience, purpose: c.purpose };
  if (decision !== undefined) body['decision'] = decision;
  const r = await signJws(key.privateJwk, new TextEncoder().encode(JSON.stringify(body)), { typ });
  if (!r.ok) throw new Error('signJws failed');
  return r.value;
}

async function declineOf(key: KeyPair, c: Challenge): Promise<string> {
  const r = await signChallengeDecline({ ownerKey: key.privateJwk, challenge: c });
  if (!r.ok) throw new Error('signChallengeDecline failed');
  return r.value.jws;
}

async function approvalOf(key: KeyPair, c: Challenge): Promise<string> {
  const r = await signChallenge({ ownerKey: key.privateJwk, challenge: c });
  if (!r.ok) throw new Error('signChallenge failed');
  return r.value.jws;
}

describe('Property 13: a decline and an approval cannot be confused', () => {
  beforeAll(async () => {
    await initKeyPool();
  });

  it('a decline never passes the approval verifier and an approval never passes the decline verifier', async () => {
    await fc.assert(
      fc.asyncProperty(arbKeyPair, arbNow, arbText, arbText, arbLifetime, async (key, now, aud, purpose, life) => {
        const c = mk(now, aud, purpose, life);
        const decline = await declineOf(key, c);
        const approval = await approvalOf(key, c);
        expect((await asApproval(decline, c, key, now + 1)).ok).toBe(false);
        expect((await asDecline(approval, c, key, now + 1)).ok).toBe(false);
        expect((await asDecline(decline, c, key, now + 1)).ok).toBe(true);
        expect((await asApproval(approval, c, key, now + 1)).ok).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });

  it('mixed typ and decision combinations fail both verifiers', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbKeyPair,
        arbNow,
        arbText,
        arbText,
        arbLifetime,
        fc.constantFrom(
          [CHALLENGE_DECLINE_JWS_TYP, undefined],
          [CHALLENGE_DECLINE_JWS_TYP, 'approve'],
          [CHALLENGE_JWS_TYP, 'decline'],
        ),
        async (key, now, aud, purpose, life, [typ, decision]) => {
          const c = mk(now, aud, purpose, life);
          const jws = await mixed(key, c, typ as string, decision);
          expect((await asApproval(jws, c, key, now + 1)).ok).toBe(false);
          expect((await asDecline(jws, c, key, now + 1)).ok).toBe(false);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('no JWS passes both verifiers', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbKeyPair,
        arbNow,
        arbText,
        arbText,
        arbLifetime,
        fc.constantFrom(CHALLENGE_JWS_TYP, CHALLENGE_DECLINE_JWS_TYP, 'other+jws'),
        fc.constantFrom(undefined, 'decline', 'approve'),
        async (key, now, aud, purpose, life, typ, decision) => {
          const c = mk(now, aud, purpose, life);
          const jws = await mixed(key, c, typ, decision);
          const a = await asApproval(jws, c, key, now + 1);
          const d = await asDecline(jws, c, key, now + 1);
          expect(a.ok && d.ok).toBe(false);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('a wrong key, a reused nonce and an expired challenge are always rejected', async () => {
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
          const jws = await declineOf(owner, c);
          expect((await asDecline(jws, c, other, now + 1)).ok).toBe(false);

          const late = await asDecline(jws, c, owner, c.expiresAt);
          expect(late).toEqual({ ok: false, reason: 'expired' });

          const store = new InMemoryNonceStore();
          expect((await asDecline(jws, c, owner, now + 1, store)).ok).toBe(true);
          expect(await asDecline(jws, c, owner, now + 1, store)).toEqual({ ok: false, reason: 'nonce_reused' });
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('approval verification is unchanged: accepts once, rejects replay, other nonce and other audience', async () => {
    await fc.assert(
      fc.asyncProperty(arbKeyPair, arbNow, arbText, arbText, arbLifetime, async (key, now, aud, purpose, life) => {
        const c = mk(now, aud, purpose, life);
        const jws = await approvalOf(key, c);
        const store = new InMemoryNonceStore();
        expect(await asApproval(jws, c, key, now + 1, store)).toEqual({ ok: true, value: { nonce: c.nonce } });
        expect(await asApproval(jws, c, key, now + 1, store)).toEqual({ ok: false, reason: 'nonce_reused' });
        const other = mk(now, aud, purpose, life);
        expect(await asApproval(jws, other, key, now + 1)).toEqual({ ok: false, reason: 'nonce_mismatch' });
        expect(await asApproval(jws, { ...c, audience: `${aud}x` }, key, now + 1)).toEqual({
          ok: false,
          reason: 'challenge_mismatch',
        });
      }),
      { numRuns: RUNS },
    );
  });

  it('never throws on arbitrary strings', async () => {
    const [key] = fc.sample(arbKeyPair, 1);
    if (key === undefined) throw new Error('no key');
    const c = mk(1_700_000_000_000, 'a', 'p', 60);
    await fc.assert(
      fc.asyncProperty(fc.string({ maxLength: 200 }), async (s) => {
        expect((await asDecline(s, c, key, 1_700_000_001_000)).ok).toBe(false);
      }),
      { numRuns: RUNS },
    );
  });
});
