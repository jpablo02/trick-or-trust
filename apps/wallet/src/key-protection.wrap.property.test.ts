import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { generateProtectedKey, unwrapOwnerKey } from './key-protection';
import { RUNS } from './testing/constants';

// Feature: wallet, Property 13: The wrapped key is bound to the PRF output and never stored in the clear
// **Validates: Requirements 1.2, 1.3, 2.3, 16.11**

const bytes32 = fc.uint8Array({ minLength: 32, maxLength: 32 });
const differs = (a: Uint8Array, b: Uint8Array): boolean => a.some((v, i) => v !== b[i]);
const distinctPair = fc.tuple(bytes32, bytes32).filter(([a, b]) => differs(a, b));

const ES256 = { name: 'ECDSA', hash: 'SHA-256' } as const;

describe('Feature: wallet, Property 13: The wrapped key is bound to the PRF output and never stored in the clear', () => {
  it('unwraps under the same PRF output and salt into a key that signs for the stored public JWK', async () => {
    await fc.assert(
      fc.asyncProperty(bytes32, bytes32, fc.uint8Array({ minLength: 1, maxLength: 64 }), async (prf, salt, msg) => {
        const rec = await generateProtectedKey('prf', prf, salt);
        const key = await unwrapOwnerKey(rec, prf, salt);
        expect(key.type).toBe('private');
        expect(key.extractable).toBe(false);
        const sig = await crypto.subtle.sign(ES256, key, msg);
        const pub = await crypto.subtle.importKey(
          'jwk',
          rec.publicJwk,
          { name: 'ECDSA', namedCurve: 'P-256' },
          false,
          ['verify'],
        );
        expect(await crypto.subtle.verify(ES256, pub, sig, msg)).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });

  it('rejects any different PRF output', async () => {
    await fc.assert(
      fc.asyncProperty(distinctPair, bytes32, async ([prf, other], salt) => {
        const rec = await generateProtectedKey('prf', prf, salt);
        await expect(unwrapOwnerKey(rec, other, salt)).rejects.toBeDefined();
      }),
      { numRuns: RUNS },
    );
  });

  it('rejects any different salt', async () => {
    await fc.assert(
      fc.asyncProperty(bytes32, distinctPair, async (prf, [salt, otherSalt]) => {
        const rec = await generateProtectedKey('prf', prf, salt);
        await expect(unwrapOwnerKey(rec, prf, otherSalt)).rejects.toBeDefined();
      }),
      { numRuns: RUNS },
    );
  });

  it('stores no CryptoKey, no PKCS#8 plaintext and no JWK "d"', async () => {
    await fc.assert(
      fc.asyncProperty(bytes32, bytes32, async (prf, salt) => {
        const rec = await generateProtectedKey('prf', prf, salt);

        for (const value of Object.values(rec)) {
          expect(value instanceof CryptoKey).toBe(false);
        }
        expect(Object.keys(rec).sort()).toEqual(['iv', 'mode', 'publicJwk', 'wrapped']);
        expect(Object.keys(rec.publicJwk).sort()).toEqual(['crv', 'kty', 'x', 'y']);
        expect('d' in rec.publicJwk).toBe(false);

        // Ciphertext = PKCS#8 (not stored) + 16-byte GCM tag; it must not parse as a key.
        await expect(
          crypto.subtle.importKey('pkcs8', new Uint8Array(rec.wrapped), { name: 'ECDSA', namedCurve: 'P-256' }, true, [
            'sign',
          ]),
        ).rejects.toBeDefined();
        expect(rec.wrapped.length).toBeGreaterThan(16);

        let asJwk: unknown;
        try {
          asJwk = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rec.wrapped));
        } catch {
          asJwk = undefined;
        }
        if (asJwk !== undefined && typeof asJwk === 'object' && asJwk !== null) {
          expect('d' in asJwk).toBe(false);
        }
      }),
      { numRuns: RUNS },
    );
  });

  it('two wraps of the same PRF output and salt differ (fresh IV)', async () => {
    await fc.assert(
      fc.asyncProperty(bytes32, bytes32, async (prf, salt) => {
        const a = await generateProtectedKey('prf', prf, salt);
        const b = await generateProtectedKey('prf', prf, salt);
        expect(a.iv).toHaveLength(12);
        expect(differs(a.iv, b.iv)).toBe(true);
        expect(differs(a.wrapped, b.wrapped)).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });
});
