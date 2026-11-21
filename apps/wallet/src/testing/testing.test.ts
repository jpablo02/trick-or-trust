import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { didToJwk } from '@trick-or-trust/seal';
import { RUNS } from './constants';
import { createFixedClock, FIXED_NOW_SECONDS } from './clock';
import { didArb, offerArb, challengeArb } from './generators';
import { generateTestKey } from './keys';

describe('test support', () => {
  it('installs fake-indexeddb', () => {
    expect(typeof indexedDB.open).toBe('function');
  });

  it('fixed clock only moves when advanced', () => {
    const clock = createFixedClock();
    expect(clock.now()).toBe(FIXED_NOW_SECONDS);
    clock.advance(10);
    expect(clock.sealClock()).toBe((FIXED_NOW_SECONDS + 10) * 1000);
  });

  it('generates a real non-extractable key with a did:jwk', async () => {
    const key = await generateTestKey();
    expect(key.privateKey.extractable).toBe(false);
    expect(key.did.startsWith('did:jwk:')).toBe(true);
    await expect(crypto.subtle.exportKey('jwk', key.privateKey)).rejects.toThrow();
  });

  it('generators produce decodable DIDs and well-formed offers and challenges', () => {
    const clock = createFixedClock();
    fc.assert(
      fc.property(didArb, offerArb, challengeArb(clock.nowMs()), (did, offer, challenge) => {
        expect(didToJwk(did).ok).toBe(true);
        expect(offer.credential_configuration_ids).toEqual(['PersonCredential']);
        expect(challenge.expiresAt).toBeGreaterThan(clock.nowMs());
      }),
      { numRuns: RUNS },
    );
  });
});
