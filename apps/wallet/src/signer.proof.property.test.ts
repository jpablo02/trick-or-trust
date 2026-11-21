import fc from 'fast-check';
import { compactVerify, decodeProtectedHeader, importJWK } from 'jose';
import { signProofJwt } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { createOwnerSigner } from './signer';
import { RUNS } from './testing/constants';
import { generateTestKey, type TestKey } from './testing/keys';
import { GrantLedger } from './unlock/grant-ledger';

// Feature: wallet, Property 2: Proof JWT built with the Owner Signer verifies and has the right shape
// Feature: wallet, Property 3: A Proof JWT never verifies under another key
// **Validates: Requirements 4.1, 4.2, 7.3, 7.6, 16.2, 16.3**

const text = fc.stringMatching(/^[A-Za-z0-9._~-]{1,64}$/);
const instant = fc.integer({ min: 1_000_000_000_000, max: 4_000_000_000_000 });

async function buildProof(key: TestKey, audience: string, nonce: string, time: number): Promise<string> {
  const ledger = new GrantLedger();
  const grant = ledger.mint(['proof'], time);
  const store = {
    getOwner: async () => ({
      mode: 'policy' as const,
      privateKey: key.privateKey,
      publicJwk: key.publicJwk,
      did: key.did as never,
      createdAt: 0,
    }),
  };
  const signer = await createOwnerSigner({ grant, step: 'proof', ledger, store, clock: () => time });
  const res = await signProofJwt({ signer, audience, nonce }, { clock: () => time });
  if (!res.ok) throw new Error(`signProofJwt failed: ${JSON.stringify(res)}`);
  return res.value.jwt;
}

async function verifyWith(jwt: string, jwk: TestKey['publicJwk']): Promise<{ payload: Record<string, unknown> }> {
  const pub = await importJWK(jwk, 'ES256');
  const { payload } = await compactVerify(jwt, pub);
  return { payload: JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown> };
}

describe('Feature: wallet, Property 2: Proof JWT built with the Owner Signer verifies and has the right shape', () => {
  it('verifies under the stored public key and has the expected header and claims', async () => {
    await fc.assert(
      fc.asyncProperty(text, text, instant, async (audience, nonce, time) => {
        const key = await generateTestKey();
        const jwt = await buildProof(key, audience, nonce, time);
        const { payload } = await verifyWith(jwt, key.publicJwk);
        expect(payload.aud).toBe(audience);
        expect(payload.nonce).toBe(nonce);
        expect(payload.iat).toBe(Math.floor(time / 1000));
        const header = decodeProtectedHeader(jwt) as Record<string, unknown>;
        expect(header.kid).toBe(key.did);
        expect(header.alg).toBe('ES256');
        for (const forbidden of ['jwk', 'x5c', 'jku', 'd']) {
          expect(header).not.toHaveProperty(forbidden);
        }
      }),
      { numRuns: RUNS },
    );
  });
});

describe('Feature: wallet, Property 3: A Proof JWT never verifies under another key', () => {
  it('rejects verification under any different public key', async () => {
    await fc.assert(
      fc.asyncProperty(text, text, instant, async (audience, nonce, time) => {
        const owner = await generateTestKey();
        const other = await generateTestKey();
        const jwt = await buildProof(owner, audience, nonce, time);
        await expect(verifyWith(jwt, other.publicJwk)).rejects.toThrow();
      }),
      { numRuns: RUNS },
    );
  });
});
