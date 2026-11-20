import { createHash, createPublicKey, verify } from 'node:crypto';
import fc from 'fast-check';
import { base64url } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { decodeJwtSegment, randomBytes, sha256, signEs256, verifyEs256 } from './platform.js';
import { arbKeyPair, initKeyPool } from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';

describe('platform properties', () => {
  beforeAll(async () => {
    await initKeyPool();
  });

  // **Validates: Requirements 2.4, 2.5**
  it('sha256 equals node:crypto for any bytes', async () => {
    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ maxLength: 512 }), async (bytes) => {
        const expected = createHash('sha256').update(bytes).digest('base64url');
        expect(base64url.encode(await sha256(bytes))).toBe(expected);
      }),
      { numRuns: RUNS },
    );
  });

  // **Validates: Requirements 2.5, 2.6, 3.4**
  it('ES256 signatures verify here and with node:crypto (P1363); a flipped bit never verifies', async () => {
    await fc.assert(
      fc.asyncProperty(arbKeyPair, fc.string({ maxLength: 200 }), fc.nat(), async (pair, message, bit) => {
        const sig = await signEs256(message, pair.privateJwk);
        expect(await verifyEs256(message, sig, pair.publicJwk)).toBe(true);
        const nodeKey = createPublicKey({ key: { ...pair.publicJwk }, format: 'jwk' });
        expect(
          verify('sha256', Buffer.from(message), { key: nodeKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')),
        ).toBe(true);
        const bytes = base64url.decode(sig);
        const i = bit % (bytes.length * 8);
        bytes[Math.floor(i / 8)] = (bytes[Math.floor(i / 8)] ?? 0) ^ (1 << (i % 8));
        expect(await verifyEs256(message, base64url.encode(bytes), pair.publicJwk)).toBe(false);
      }),
      { numRuns: RUNS },
    );
  });

  // **Validates: Requirements 2.2**
  it('decodeJwtSegment round-trips objects and never throws on random strings', () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string({ maxLength: 10 }), fc.jsonValue()), (obj) => {
        const seg = base64url.encode(new TextEncoder().encode(JSON.stringify(obj)));
        expect(decodeJwtSegment(seg)).toEqual(JSON.parse(JSON.stringify(obj)));
      }),
      { numRuns: RUNS },
    );
    fc.assert(
      fc.property(fc.string({ maxLength: 100 }), (s) => {
        const out = decodeJwtSegment(s);
        expect(out === undefined || (typeof out === 'object' && !Array.isArray(out))).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });

  // **Validates: Requirements 2.3**
  it('randomBytes(n) has length n', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 256 }), (n) => {
        expect(randomBytes(n)).toHaveLength(n);
      }),
      { numRuns: RUNS },
    );
  });
});
