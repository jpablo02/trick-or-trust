import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { issueBinding, verifyBinding } from './binding.js';
import { createChallenge, signChallenge, verifyChallengeResponse } from './challenge.js';
import { jwkToDid } from './did.js';
import { InMemoryNonceStore } from './nonce-store.js';
import { emptyRevocationList } from './revocation.js';
import { initKeyPool, keyPool, type KeyPair } from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';
import { signerFromPrivateJwk } from './testing/signers.js';
import type { Result } from './types.js';

beforeAll(async () => {
  await initKeyPool();
}, 60_000);

function unwrap<T>(what: string, result: Result<T>): T {
  if (!result.ok) throw new Error(`${what} failed with ${result.reason}`);
  return result.value;
}

describe('seal-signer-callback isolation', () => {
  // Feature: seal-signer-callback, Property 12: No state is shared between calls
  // **Validates: Requirements 8.6**
  it('Property 12: No state is shared between calls', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.nat({ max: 7 }), { minLength: 2, maxLength: 8 }),
        fc.boolean(),
        async (indexes, concurrent) => {
          const keys = keyPool();
          const pairs = indexes.map((i) => keys[i % keys.length] as KeyPair);
          const now = 1_700_000_000_000;
          const ctx = { clock: () => now };
          const revocations = emptyRevocationList();
          const agentDid = unwrap('agent did', jwkToDid((keys[0] as KeyPair).publicJwk));

          const signOne = async (pair: KeyPair, n: number) => {
            const signer = signerFromPrivateJwk(pair);
            const challenge = unwrap(
              'challenge',
              createChallenge({ audience: `aud-${n}`, purpose: `purpose-${n}`, lifetimeSeconds: 60 }, ctx),
            );
            const response = unwrap('sign', await signChallenge({ ownerKey: signer, challenge }));
            const binding = unwrap(
              'binding',
              await issueBinding({ agentDid, expiresAt: now + 60_000, ownerKey: signerFromPrivateJwk(pair) }, ctx),
            );
            return { pair, challenge, response, binding };
          };

          const outputs = concurrent
            ? await Promise.all(pairs.map((p, n) => signOne(p, n)))
            : await (async () => {
                const acc: Awaited<ReturnType<typeof signOne>>[] = [];
                for (const [n, p] of pairs.entries()) acc.push(await signOne(p, n));
                return acc;
              })();

          for (const out of outputs) {
            for (const other of pairs) {
              const verified = await verifyChallengeResponse(
                { response: out.response, challenge: out.challenge, ownerKey: other.publicJwk },
                { clock: ctx.clock, nonceStore: new InMemoryNonceStore() },
              );
              expect(verified.ok).toBe(other === out.pair);
            }
            // The binding verifies, and names exactly the Signer used for this call as its issuer.
            const bound = await verifyBinding({ credential: out.binding.credential, revocations }, ctx);
            expect(bound.ok).toBe(true);
            const ownerDid = unwrap('owner did', jwkToDid(out.pair.publicJwk));
            const iss = JSON.parse(
              Buffer.from(out.binding.credential.split('~')[0]!.split('.')[1]!, 'base64url').toString('utf8'),
            ).iss;
            expect(iss).toBe(ownerDid);
            for (const other of pairs) {
              if (other !== out.pair) expect(iss).not.toBe(unwrap('did', jwkToDid(other.publicJwk)));
            }
          }
        },
      ),
      { numRuns: RUNS },
    );
  }, 120_000);
});
