// Feature: agent-key-store-protection, Property 1: Key file round trip
// **Validates: Requirements 6.1, 6.2, 6.3, 6.6**
import { jwkToDid, type PublicJwk } from '@trick-or-trust/seal';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseKeyFile, printKeyFileV1, printKeyFileV2, type KeyFileV1, type KeyFileV2 } from './key-file.js';

const coordinate = fc.stringMatching(/^[A-Za-z0-9_-]{43}$/);

const publicJwk: fc.Arbitrary<PublicJwk> = fc
  .record({ x: coordinate, y: coordinate })
  .map(({ x, y }) => ({ kty: 'EC', crv: 'P-256', x, y }) as PublicJwk);

const keyFileV1: fc.Arbitrary<KeyFileV1> = fc
  .tuple(publicJwk, fc.stringMatching(/^[A-Za-z0-9_-]{43}$/))
  .map(([pub, d]) => ({ v: 1, privateJwk: { ...pub, d } }) as KeyFileV1);

const keyFileV2: fc.Arbitrary<KeyFileV2> = fc
  .tuple(publicJwk, fc.uint8Array({ minLength: 1, maxLength: 512 }))
  .map(([pub, bytes]) => {
    const did = jwkToDid(pub);
    if (!did.ok) throw new Error('generator produced an invalid JWK');
    return {
      v: 2,
      protection: 'dpapi',
      did: did.value,
      publicJwk: pub,
      blob: Buffer.from(bytes).toString('base64'),
    } as KeyFileV2;
  });

describe('Key file round trip', () => {
  it('parse(printV1(v)) equals v', () => {
    fc.assert(
      fc.property(keyFileV1, (v) => {
        expect(parseKeyFile(printKeyFileV1(v))).toEqual({ ok: true, value: v });
      }),
      { numRuns: 200 },
    );
  });

  it('parse(printV2(v)) equals v', () => {
    fc.assert(
      fc.property(keyFileV2, (v) => {
        expect(parseKeyFile(printKeyFileV2(v))).toEqual({ ok: true, value: v });
      }),
      { numRuns: 200 },
    );
  });

  it('prints V2 fields in the order v, protection, did, publicJwk, blob', () => {
    fc.assert(
      fc.property(keyFileV2, (v) => {
        expect(Object.keys(JSON.parse(printKeyFileV2(v)) as object)).toEqual([
          'v',
          'protection',
          'did',
          'publicJwk',
          'blob',
        ]);
      }),
      { numRuns: 100 },
    );
  });
});
