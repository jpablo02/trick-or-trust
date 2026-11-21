import { beforeAll, describe, it } from 'vitest';
import fc from 'fast-check';
import { verifyProofJwt } from './proof.js';
import { buildProof, createTestWallet } from './test-wallet.js';
import type { TestWallet } from './test-wallet.js';

const ISSUER = 'https://registry.example.test';
const NOW = 1_800_000_000_000; // whole second, so iat offsets are exact
const NUM_RUNS = 100;

let wallet: TestWallet;
beforeAll(async () => {
  wallet = await createTestWallet();
});

const nonceArb = fc.stringMatching(/^[A-Za-z0-9_-]{8,32}$/);

describe('Feature: registry, Property 12: Proof claims are checked', () => {
  it('rejects any aud other than the issuer', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.webUrl().filter((u) => u !== ISSUER),
        nonceArb,
        async (audience, nonce) => {
          const proof = await buildProof(wallet, { audience, now: NOW, nonce });
          const res = await verifyProofJwt(proof, { issuer: ISSUER, now: NOW });
          return !res.ok && res.error === 'invalid_proof';
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it('rejects iat more than 60 seconds in the future', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 61, max: 10_000_000 }), nonceArb, async (ahead, nonce) => {
        const proof = await buildProof(wallet, { audience: ISSUER, now: NOW + ahead * 1000, nonce });
        const res = await verifyProofJwt(proof, { issuer: ISSUER, now: NOW });
        return !res.ok && res.error === 'invalid_proof';
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it('accepts iat at most 60 seconds in the future (or past) with the correct aud', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: -3600, max: 60 }), nonceArb, async (offset, nonce) => {
        const proof = await buildProof(wallet, { audience: ISSUER, now: NOW + offset * 1000, nonce });
        const res = await verifyProofJwt(proof, { issuer: ISSUER, now: NOW });
        return res.ok && res.value.nonce === nonce && res.value.subject === wallet.did;
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
