import fc from 'fast-check';
import { base64url } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  CHALLENGE_DECLINE_JWS_TYP,
  CHALLENGE_JWS_TYP,
  signChallenge,
  signChallengeDecline,
  verifyChallengeDecline,
  verifyChallengeResponse,
} from './challenge.js';
import { jwkToDid } from './did.js';
import { InMemoryNonceStore } from './nonce-store.js';
import { signJws } from './jws.js';
import { PROOF_JWT_TYP, signProofJwt } from './proof.js';
import {
  REVOCATION_LIST_JWS_TYP,
  acceptRevocationList,
  signRevocationList,
  verifyRevocationList,
} from './revocation-signed.js';
import type { SignedRevocationList } from './revocation-signed.js';
import { serializeRevocationList } from './revocation.js';
import { RUNS } from './testing/config.js';
import { arbGarbage, arbKeyPair, initKeyPool } from './testing/arbitraries.js';
import type { KeyPair } from './testing/arbitraries.js';
import type { Challenge, Did } from './types.js';

const NOW = 1_800_000_000_000;
const ctx = { clock: () => NOW };

function didOf(pair: KeyPair): Did {
  const did = jwkToDid(pair.publicJwk);
  if (!did.ok) throw new Error('did');
  return did.value;
}

const arbIds = fc.array(fc.string({ minLength: 1, maxLength: 24 }), { maxLength: 30 });
const arbVersion = fc.integer({ min: 1, max: 1_000_000 });

async function signList(pair: KeyPair, ids: string[], version: number): Promise<string> {
  const r = await signRevocationList(
    { ownerKey: pair.privateJwk, ownerDid: didOf(pair), ids, version },
    ctx,
  );
  if (!r.ok) throw new Error(`sign ${r.reason}`);
  return r.value.jws;
}

describe('signed revocation list properties', () => {
  beforeAll(async () => {
    await initKeyPool();
  });

  // Feature: gatekeeper, Property 8: Signed list integrity
  // **Validates: Requirements 11.1, 11.4, 11.5, 11.7, 19.1**
  describe('Feature: gatekeeper, Property 8', () => {
    it('round trips: same ids (sorted, unique), version and owner', async () => {
      await fc.assert(
        fc.asyncProperty(arbKeyPair, arbIds, arbVersion, async (pair, ids, version) => {
          const owner = didOf(pair);
          const jws = await signList(pair, ids, version);
          const r = await verifyRevocationList({ jws, expectedOwner: owner });
          expect(r.ok).toBe(true);
          if (!r.ok) return;
          expect(r.value.list.ids).toEqual([...new Set(ids)].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)));
          expect(r.value.version).toBe(version);
          expect(r.value.owner).toBe(owner);
        }),
        { numRuns: RUNS },
      );
    });

    it('any single changed bit in any part fails', async () => {
      await fc.assert(
        fc.asyncProperty(
          arbKeyPair,
          arbIds,
          arbVersion,
          fc.nat(2),
          fc.nat(10_000),
          fc.nat(7),
          async (pair, ids, version, partIndex, byteSeed, bit) => {
            const jws = await signList(pair, ids, version);
            const parts = jws.split('.');
            const bytes = base64url.decode(parts[partIndex] as string);
            const i = byteSeed % bytes.length;
            bytes[i] = (bytes[i] as number) ^ (1 << bit);
            parts[partIndex] = base64url.encode(bytes);
            const r = await verifyRevocationList({ jws: parts.join('.'), expectedOwner: didOf(pair) });
            expect(r.ok).toBe(false);
          },
        ),
        { numRuns: RUNS },
      );
    });

    it('another owner key or another expected DID fails', async () => {
      await fc.assert(
        fc.asyncProperty(
          arbKeyPair,
          arbKeyPair,
          arbIds,
          arbVersion,
          async (pair, other, ids, version) => {
            fc.pre(didOf(pair) !== didOf(other));
            const jws = await signList(pair, ids, version);
            expect((await verifyRevocationList({ jws, expectedOwner: didOf(other) })).ok).toBe(false);
            // A list signed by `other` with `pair`'s DID as iss never verifies for `pair`.
            const forged = await signJws(
              other.privateJwk,
              new TextEncoder().encode(
                JSON.stringify({ v: 1, ids: [...new Set(ids)].sort(), version, iat: 1, iss: didOf(pair) }),
              ),
              { typ: REVOCATION_LIST_JWS_TYP },
            );
            if (!forged.ok) throw new Error('sign');
            expect((await verifyRevocationList({ jws: forged.value, expectedOwner: didOf(pair) })).ok).toBe(false);
          },
        ),
        { numRuns: RUNS },
      );
    });

    it('any other typ fails, even with a valid list payload signed by the owner', async () => {
      const arbTyp = fc.oneof(
        fc.constantFrom(CHALLENGE_JWS_TYP, CHALLENGE_DECLINE_JWS_TYP, PROOF_JWT_TYP, 'JWT', 'vc+sd-jwt'),
        fc.string({ maxLength: 30 }).filter((t) => t !== REVOCATION_LIST_JWS_TYP),
      );
      await fc.assert(
        fc.asyncProperty(arbKeyPair, arbIds, arbVersion, arbTyp, async (pair, ids, version, typ) => {
          const owner = didOf(pair);
          const s = await signJws(
            pair.privateJwk,
            new TextEncoder().encode(
              JSON.stringify({ v: 1, ids: [...new Set(ids)].sort(), version, iat: 1, iss: owner }),
            ),
            { typ },
          );
          if (!s.ok) throw new Error('sign');
          expect((await verifyRevocationList({ jws: s.value, expectedOwner: owner })).ok).toBe(false);
        }),
        { numRuns: RUNS },
      );
    });

    it('other JWS kinds never verify as a list, and a list verifies as none of them', async () => {
      await fc.assert(
        fc.asyncProperty(
          arbKeyPair,
          arbIds,
          arbVersion,
          fc.string({ minLength: 1, maxLength: 20 }),
          async (pair, ids, version, text) => {
            const owner = didOf(pair);
            const challenge: Challenge = {
              nonce: `n-${text}`,
              audience: 'aud',
              purpose: 'p',
              expiresAt: NOW + 60_000,
            };
            const approval = await signChallenge({ ownerKey: pair.privateJwk, challenge });
            const decline = await signChallengeDecline({ ownerKey: pair.privateJwk, challenge });
            const proof = await signProofJwt({ signer: pair.privateJwk, audience: 'aud', nonce: 'n' }, ctx);
            if (!approval.ok || !decline.ok || !proof.ok) throw new Error('sign');
            for (const other of [approval.value.jws, decline.value.jws, proof.value.jwt]) {
              expect((await verifyRevocationList({ jws: other, expectedOwner: owner })).ok).toBe(false);
            }

            const list = await signList(pair, ids, version);
            const fresh = () => ({ clock: () => NOW, nonceStore: new InMemoryNonceStore() });
            const args = { response: { jws: list }, challenge, ownerKey: pair.publicJwk };
            expect((await verifyChallengeResponse(args, fresh())).ok).toBe(false);
            expect((await verifyChallengeDecline(args, fresh())).ok).toBe(false);
          },
        ),
        { numRuns: RUNS },
      );
    });

    it('never throws on any input', async () => {
      await fc.assert(
        fc.asyncProperty(arbGarbage, arbGarbage, async (jws, expectedOwner) => {
          const r = await verifyRevocationList({ jws, expectedOwner } as never);
          expect(r.ok).toBe(false);
          expect((await verifyRevocationList(jws as never)).ok).toBe(false);
        }),
        { numRuns: RUNS },
      );
    });
  });

  // Feature: gatekeeper, Property 9 (pure part): Anti-rollback
  // **Validates: Requirements 11.8, 14.3, 14.4, 19.1**
  describe('Feature: gatekeeper, Property 9', () => {
    const owner = 'did:jwk:test' as Did;
    const arbEntry: fc.Arbitrary<SignedRevocationList> = fc
      .tuple(fc.integer({ min: 1, max: 6 }), fc.uniqueArray(fc.constantFrom('a', 'b', 'c'), { maxLength: 3 }))
      .map(([version, ids]) => ({ list: { ids: [...ids].sort() }, version, iat: 1, owner }));

    it('over any sequence the accepted version never decreases and conflicts are rollbacks', () => {
      fc.assert(
        fc.property(fc.array(arbEntry, { maxLength: 40 }), (candidates) => {
          let cached: SignedRevocationList | undefined;
          for (const candidate of candidates) {
            const before = cached?.version;
            const outcome = acceptRevocationList(cached, candidate);
            if (cached === undefined || candidate.version > cached.version) {
              expect(outcome.kind).toBe('accept');
            } else if (
              candidate.version === cached.version &&
              serializeRevocationList(candidate.list) === serializeRevocationList(cached.list)
            ) {
              expect(outcome.kind).toBe('unchanged');
            } else {
              // lower version, or the same version with other content
              expect(outcome.kind).toBe('rollback');
            }
            if (outcome.kind === 'accept') cached = candidate;
            if (before !== undefined) expect(cached?.version).toBeGreaterThanOrEqual(before);
          }
        }),
        { numRuns: RUNS },
      );
    });

    it('the same version with other content is always a rollback', () => {
      fc.assert(
        fc.property(arbEntry, arbEntry, (cached, other) => {
          fc.pre(serializeRevocationList(cached.list) !== serializeRevocationList(other.list));
          expect(acceptRevocationList(cached, { ...other, version: cached.version })).toEqual({
            kind: 'rollback',
          });
        }),
        { numRuns: RUNS },
      );
    });
  });
});
