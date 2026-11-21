import fc from 'fast-check';
import { base64url } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { didToJwk } from './did.js';
import { PROOF_JWT_TYP, signProofJwt } from './proof.js';
import { arbKeyPair, initKeyPool } from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';
import { signerFromPrivateJwk } from './testing/signers.js';

beforeAll(async () => {
  await initKeyPool();
}, 60_000);

function decodeJson(segment: string): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(base64url.decode(segment))) as Record<string, unknown>;
}

const arbText = fc.string({ minLength: 1, maxLength: 256 });
// Whole range of valid Clock instants (epoch ms, integer, non-negative).
const arbClock = fc.integer({ min: 0, max: 4_102_444_800_000 });

describe('Feature: seal-signer-callback, Property 9: Proof JWT has exactly the OID4VCI shape', () => {
  it('has exactly the OID4VCI header and payload for both key kinds', async () => {
    await fc.assert(
      fc.asyncProperty(arbKeyPair, arbText, arbText, arbClock, async (pair, audience, nonce, now) => {
        const ctx = { clock: () => now };
        const viaJwk = await signProofJwt({ signer: pair.privateJwk, audience, nonce }, ctx);
        const viaSigner = await signProofJwt({ signer: signerFromPrivateJwk(pair), audience, nonce }, ctx);
        expect(viaJwk.ok).toBe(true);
        expect(viaSigner.ok).toBe(true);
        if (!viaJwk.ok || !viaSigner.ok) return;

        const decoded = [viaJwk.value.jwt, viaSigner.value.jwt].map((jwt) => {
          const parts = jwt.split('.');
          expect(parts).toHaveLength(3);
          return { header: decodeJson(parts[0] as string), payload: decodeJson(parts[1] as string) };
        });

        for (const { header, payload } of decoded) {
          expect(Object.keys(header).sort()).toEqual(['alg', 'kid', 'typ']);
          expect(header['typ']).toBe(PROOF_JWT_TYP);
          expect(header['typ']).toBe('openid4vci-proof+jwt');
          expect(header['alg']).toBe('ES256');
          for (const forbidden of ['jwk', 'x5c', 'jku', 'd']) expect(header).not.toHaveProperty(forbidden);

          expect(Object.keys(payload).sort()).toEqual(['aud', 'iat', 'nonce']);
          expect(payload['aud']).toBe(audience);
          expect(payload['nonce']).toBe(nonce);
          expect(payload['iat']).toBe(Math.floor(now / 1000));

          const key = didToJwk(header['kid']);
          expect(key.ok).toBe(true);
          if (key.ok) expect(key.value).toEqual({ kty: 'EC', crv: 'P-256', x: pair.publicJwk.x, y: pair.publicJwk.y });
        }

        expect(decoded[0]!.header).toEqual(decoded[1]!.header);
        expect(decoded[0]!.payload).toEqual(decoded[1]!.payload);
      }),
      { numRuns: RUNS },
    );
  });
});
