import { webcrypto } from 'node:crypto';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { jwkToDid, signProofJwt } from '@trick-or-trust/seal';
import type { PublicJwk, Signer } from '@trick-or-trust/seal';
import { verifyProofJwt } from './proof.js';

// Feature: seal-signer-callback, Property 10: Registry accepts every Proof JWT the Seal produces
// **Validates: Requirements 6.5, 9.8**

const audience = fc.constantFrom('https://registry.example', 'http://localhost:8787', 'https://r.example/base');
const nonce = fc.string({ minLength: 1, maxLength: 100 });
const now = fc.integer({ min: 1_600_000_000_000, max: 2_000_000_000_000 });

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

/** Inline Signer over a non-extractable WebCrypto ES256 key. */
async function createSigner(): Promise<Signer> {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const jwk = await webcrypto.subtle.exportKey('jwk', pair.publicKey);
  const publicJwk: PublicJwk = { kty: 'EC', crv: 'P-256', x: jwk.x as string, y: jwk.y as string };
  return {
    publicJwk,
    sign: async (data: string) => {
      const sig = await webcrypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        pair.privateKey,
        new TextEncoder().encode(data),
      );
      return b64url(new Uint8Array(sig));
    },
  };
}

describe('Property 10: Registry accepts every Proof JWT the Seal produces', () => {
  it('accepts a Seal proof signed through a Signer, with subject = kid and the same nonce', async () => {
    await fc.assert(
      fc.asyncProperty(audience, nonce, now, async (aud, n, t) => {
        const signer = await createSigner();
        const kid = jwkToDid(signer.publicJwk);
        expect(kid.ok).toBe(true);
        if (!kid.ok) return;

        const signed = await signProofJwt({ signer, audience: aud, nonce: n }, { clock: () => t });
        expect(signed.ok).toBe(true);
        if (!signed.ok) return;

        const result = await verifyProofJwt(signed.value.jwt, { issuer: aud, now: t });
        expect(result).toEqual({ ok: true, value: { subject: kid.value, nonce: n } });
      }),
      { numRuns: 100 },
    );
  });
});
