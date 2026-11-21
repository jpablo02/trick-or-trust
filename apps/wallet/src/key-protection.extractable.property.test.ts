import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { generateProtectedKey, unwrapOwnerKey } from './key-protection';
import { RUNS } from './testing/constants';

// Feature: wallet, Property 1: The key available to the Signer is non-extractable
// **Validates: Requirements 1.4, 1.7, 2.3, 16.1**

const bytes32 = fc.uint8Array({ minLength: 32, maxLength: 32 });

async function expectNonExtractableSigningKey(key: CryptoKey): Promise<void> {
  expect(key.type).toBe('private');
  expect(key.extractable).toBe(false);
  expect([...key.usages]).toEqual(['sign']);
  await expect(crypto.subtle.exportKey('pkcs8', key)).rejects.toThrow();
  await expect(crypto.subtle.exportKey('jwk', key)).rejects.toThrow();
}

describe('Feature: wallet, Property 1: The key available to the Signer is non-extractable', () => {
  it('Policy_Mode: the stored private key is non-extractable, sign-only and cannot be exported', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        const rec = await generateProtectedKey('policy');
        await expectNonExtractableSigningKey(rec.privateKey);
      }),
      { numRuns: RUNS },
    );
  });

  it('PRF_Mode: the Unlocked_Key from unwrapOwnerKey is non-extractable, sign-only and cannot be exported', async () => {
    await fc.assert(
      fc.asyncProperty(bytes32, bytes32, async (prf, salt) => {
        const rec = await generateProtectedKey('prf', prf, salt);
        expect('privateKey' in rec).toBe(false);
        const key = await unwrapOwnerKey(rec, prf, salt);
        await expectNonExtractableSigningKey(key);
      }),
      { numRuns: RUNS },
    );
  });
});
