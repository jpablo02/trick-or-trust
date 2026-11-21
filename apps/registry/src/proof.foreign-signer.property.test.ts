import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { verifyProofJwt } from './proof.js';
import { buildProof, createTestWallet } from './test-wallet.js';

// Feature: registry, Property 10: A proof signed by a foreign key is rejected
// **Validates: Requirements 7.4, 7.5, 12.3**

const audience = fc.constantFrom('https://registry.example', 'http://localhost:8787', 'https://r.example/base');
const nonce = fc.string({ minLength: 1, maxLength: 40 });
const now = fc.integer({ min: 1_600_000_000_000, max: 2_000_000_000_000 });

describe('Property 10: A proof signed by a foreign key is rejected', () => {
  it('rejects a proof whose kid is the owner but whose signature is from another key', async () => {
    await fc.assert(
      fc.asyncProperty(audience, nonce, now, async (aud, n, t) => {
        const owner = await createTestWallet();
        const attacker = await createTestWallet();
        const proof = await buildProof(owner, {
          audience: aud,
          now: t,
          nonce: n,
          mutation: 'wrong_signer',
          otherSigner: attacker,
        });
        const result = await verifyProofJwt(proof, { issuer: aud, now: t });
        expect(result).toEqual({ ok: false, error: 'invalid_proof' });
      }),
      { numRuns: 100 },
    );
  });

  it('control: a valid proof from the owner key is accepted with the owner DID and nonce', async () => {
    await fc.assert(
      fc.asyncProperty(audience, nonce, now, async (aud, n, t) => {
        const owner = await createTestWallet();
        const proof = await buildProof(owner, { audience: aud, now: t, nonce: n });
        const result = await verifyProofJwt(proof, { issuer: aud, now: t });
        expect(result).toEqual({ ok: true, value: { subject: owner.did, nonce: n } });
      }),
      { numRuns: 100 },
    );
  });
});
