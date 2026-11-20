import { base64url } from 'jose';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { createChallenge, signChallenge, verifyChallengeResponse } from './challenge.js';
import { InMemoryNonceStore } from './nonce-store.js';
import { arbKeyPair, initKeyPool, type KeyPair } from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';
import { SpyNonceStore, ThrowingNonceStore } from './testing/doubles.js';
import type { Challenge, NonceStore } from './types.js';

const arbNow = fc.integer({ min: 1_700_000_000, max: 2_000_000_000 }).map((s) => s * 1000);
const arbText = fc.string({ minLength: 1, maxLength: 256 });
const arbLifetime = fc.integer({ min: 1, max: 300 });

const arbFreshInput = fc.record({
  now: arbNow,
  audience: arbText,
  purpose: arbText,
  lifetime: arbLifetime,
});

function mk(now: number, audience: string, purpose: string, lifetimeSeconds: number): Challenge {
  const c = createChallenge({ audience, purpose, lifetimeSeconds }, { clock: () => now });
  if (!c.ok) throw new Error('createChallenge failed');
  return c.value;
}

async function signed(key: KeyPair, challenge: Challenge) {
  const r = await signChallenge({ ownerKey: key.privateJwk, challenge });
  if (!r.ok) throw new Error('signChallenge failed');
  return r.value;
}

const verify = (
  response: { jws: string },
  challenge: Challenge,
  ownerKey: KeyPair['publicJwk'],
  now: number,
  nonceStore: NonceStore,
) => verifyChallengeResponse({ response, challenge, ownerKey }, { clock: () => now, nonceStore });

describe('challenge properties', () => {
  beforeAll(async () => {
    await initKeyPool();
  });

  // Feature: seal, Property 9: Challenge creation yields a fresh nonce, correct expiry, and enforces bounds
  // **Validates: Requirements 7.1, 7.2, 7.3, 7.4**
  it('Property 9: creation has >=128-bit unique nonce and expiry = clock + lifetime', () => {
    fc.assert(
      fc.property(arbFreshInput, ({ now, audience, purpose, lifetime }) => {
        const c = mk(now, audience, purpose, lifetime);
        expect(base64url.decode(c.nonce).length).toBeGreaterThanOrEqual(16);
        expect(c.expiresAt).toBe(now + lifetime * 1000);
        expect(c.audience).toBe(audience);
        expect(c.purpose).toBe(purpose);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 9: Challenge creation yields a fresh nonce, correct expiry, and enforces bounds
  // **Validates: Requirements 7.1, 7.2, 7.3, 7.4**
  it('Property 9: nonces are unique across many challenges', () => {
    fc.assert(
      fc.property(arbNow, (now) => {
        const nonces = new Set<string>();
        for (let i = 0; i < 200; i++) nonces.add(mk(now, 'a', 'p', 60).nonce);
        expect(nonces.size).toBe(200);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 9: Challenge creation yields a fresh nonce, correct expiry, and enforces bounds
  // **Validates: Requirements 7.1, 7.2, 7.3, 7.4**
  it('Property 9: out-of-bounds lifetime or text is rejected', () => {
    const badLifetime = fc.oneof(
      fc.integer({ max: 0 }),
      fc.integer({ min: 301, max: 1_000_000 }),
      fc.double({ min: 1.01, max: 299.99, noInteger: true }),
      fc.constantFrom(NaN, Infinity, -Infinity),
    );
    fc.assert(
      fc.property(arbNow, arbText, arbText, badLifetime, (now, audience, purpose, lifetimeSeconds) => {
        expect(createChallenge({ audience, purpose, lifetimeSeconds }, { clock: () => now })).toEqual({
          ok: false,
          reason: 'invalid_expiry',
        });
      }),
      { numRuns: RUNS },
    );
    const badText = fc.oneof(fc.constant(''), fc.string({ minLength: 257, maxLength: 400 }));
    fc.assert(
      fc.property(arbNow, badText, arbText, arbLifetime, fc.boolean(), (now, bad, good, lifetimeSeconds, swap) => {
        const args = swap
          ? { audience: good, purpose: bad, lifetimeSeconds }
          : { audience: bad, purpose: good, lifetimeSeconds };
        expect(createChallenge(args, { clock: () => now })).toEqual({ ok: false, reason: 'invalid_input' });
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 10: A challenge response verifies only for the exact challenge, owner key, and time
  // **Validates: Requirements 7.5, 7.6, 7.7, 7.8, 7.9**
  it('Property 10: exact challenge, key and time verifies and consumes the nonce once', async () => {
    await fc.assert(
      fc.asyncProperty(arbKeyPair, arbFreshInput, fc.double({ min: 0, max: 1, noNaN: true }), async (key, i, f) => {
        const c = mk(i.now, i.audience, i.purpose, i.lifetime);
        const response = await signed(key, c);
        const store = new SpyNonceStore();
        const at = i.now + Math.floor(f * (i.lifetime * 1000 - 1));
        const r = await verify(response, c, key.publicJwk, at, store);
        expect(r).toEqual({ ok: true, value: { nonce: c.nonce } });
        expect(store.consumed).toEqual([c.nonce]);
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 10: A challenge response verifies only for the exact challenge, owner key, and time
  // **Validates: Requirements 7.5, 7.6, 7.7, 7.8, 7.9**
  it('Property 10: wrong key, nonce, audience, purpose or time is rejected without touching the store', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbKeyPair,
        arbKeyPair,
        arbFreshInput,
        arbText,
        fc.integer({ min: 0, max: 100_000 }),
        async (key, otherKey, i, otherText, lateMs) => {
          const c = mk(i.now, i.audience, i.purpose, i.lifetime);
          const response = await signed(key, c);
          const store = new SpyNonceStore();
          const inTime = i.now;

          if (otherKey.publicJwk.x !== key.publicJwk.x) {
            expect(await verify(response, c, otherKey.publicJwk, inTime, store)).toEqual({
              ok: false,
              reason: 'invalid_signature',
            });
          }

          const other = mk(i.now, i.audience, i.purpose, i.lifetime); // different random nonce
          expect(await verify(response, { ...c, nonce: other.nonce }, key.publicJwk, inTime, store)).toEqual({
            ok: false,
            reason: 'nonce_mismatch',
          });

          if (otherText !== c.audience) {
            expect(await verify(response, { ...c, audience: otherText }, key.publicJwk, inTime, store)).toEqual({
              ok: false,
              reason: 'challenge_mismatch',
            });
          }
          if (otherText !== c.purpose) {
            expect(await verify(response, { ...c, purpose: otherText }, key.publicJwk, inTime, store)).toEqual({
              ok: false,
              reason: 'challenge_mismatch',
            });
          }

          // Exactly at expiry and after: expired.
          for (const at of [c.expiresAt, c.expiresAt + lateMs]) {
            expect(await verify(response, c, key.publicJwk, at, store)).toEqual({ ok: false, reason: 'expired' });
          }

          expect(store.untouched).toBe(true);
        },
      ),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 11: A challenge nonce is single use
  // **Validates: Requirements 7.10, 7.11, 12.4, 12.7**
  it('Property 11: second verification of the same response yields nonce_reused', async () => {
    await fc.assert(
      fc.asyncProperty(arbKeyPair, arbFreshInput, fc.integer({ min: 1, max: 5 }), async (key, i, repeats) => {
        const c = mk(i.now, i.audience, i.purpose, i.lifetime);
        const response = await signed(key, c);
        const store = new InMemoryNonceStore();
        expect((await verify(response, c, key.publicJwk, i.now, store)).ok).toBe(true);
        for (let n = 0; n < repeats; n++) {
          expect(await verify(response, c, key.publicJwk, i.now, store)).toEqual({
            ok: false,
            reason: 'nonce_reused',
          });
        }
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 11: A challenge nonce is single use
  // **Validates: Requirements 7.10, 7.11, 12.4, 12.7**
  it('Property 11: a failing nonce store yields store_unavailable', async () => {
    await fc.assert(
      fc.asyncProperty(arbKeyPair, arbFreshInput, async (key, i) => {
        const c = mk(i.now, i.audience, i.purpose, i.lifetime);
        const response = await signed(key, c);
        const store = new ThrowingNonceStore();
        expect(await verify(response, c, key.publicJwk, i.now, store)).toEqual({
          ok: false,
          reason: 'store_unavailable',
        });
        expect(store.calls).toBe(1);
      }),
      { numRuns: RUNS },
    );
  });
});
