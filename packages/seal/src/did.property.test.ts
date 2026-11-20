import fc from 'fast-check';
import { base64url } from 'jose';
import { describe, expect, it } from 'vitest';
import { didToJwk, jwkToDid } from './did.js';
import { RUNS } from './testing/config.js';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'.split('');
const coordinate = fc.array(fc.constantFrom(...B64), { minLength: 43, maxLength: 43 }).map((c) => c.join(''));
const publicJwk = fc.record({ kty: fc.constant('EC'), crv: fc.constant('P-256'), x: coordinate, y: coordinate });
const privateMember = fc.constantFrom('d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k');

const encode = (value: unknown): string => `did:jwk:${base64url.encode(new TextEncoder().encode(JSON.stringify(value)))}`;

describe('Did_Jwk properties', () => {
  // Feature: seal, Property 1: Did_Jwk round trip
  // **Validates: Requirements 2.3, 12.6**
  it('Property 1: didToJwk(jwkToDid(jwk)) returns the canonical jwk', () => {
    fc.assert(
      fc.property(publicJwk, (jwk) => {
        const did = jwkToDid(jwk);
        expect(did.ok).toBe(true);
        if (!did.ok) return;
        const back = didToJwk(did.value);
        expect(back.ok).toBe(true);
        if (back.ok) expect(back.value).toEqual({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y });
      }),
      { numRuns: RUNS },
    );
  });

  // Feature: seal, Property 2: Malformed keys and identifiers are rejected with the specific reason
  // **Validates: Requirements 2.4, 2.5, 2.6**
  describe('Property 2: malformed input is rejected with the specific reason', () => {
    const reason = (r: { ok: boolean }): unknown => (r as { reason?: unknown }).reason;

    it('didToJwk returns invalid_did for malformed identifiers', () => {
      const malformed = fc.oneof(
        fc.constant(''),
        fc.constant('did:jwk:'),
        fc.string({ maxLength: 50 }).filter((s) => !s.startsWith('did:jwk:')),
        fc.string({ minLength: 1, maxLength: 50 }).filter((s) => !/^[A-Za-z0-9_-]+$/.test(s)).map((s) => `did:jwk:${s}`),
        fc.oneof(fc.array(fc.integer()), fc.integer(), fc.string(), fc.constant(null)).map(encode),
        fc.tuple(publicJwk, privateMember, fc.string({ minLength: 1, maxLength: 10 })).map(([jwk, m, v]) => encode({ ...jwk, [m]: v })),
        fc.tuple(publicJwk, fc.constantFrom('kty', 'crv', 'x', 'y')).map(([jwk, k]) => {
          const copy: Record<string, unknown> = { ...jwk };
          delete copy[k];
          return encode(copy);
        }),
        fc.integer({ min: 4100, max: 5000 }).map((n) => `did:jwk:${'A'.repeat(n)}`),
      );
      fc.assert(
        fc.property(malformed, (did) => {
          const r = didToJwk(did);
          expect(r.ok).toBe(false);
          expect(reason(r)).toBe('invalid_did');
        }),
        { numRuns: RUNS },
      );
    });

    it('didToJwk returns invalid_did for non-string input', () => {
      fc.assert(
        fc.property(fc.oneof(fc.integer(), fc.constant(null), fc.constant(undefined), fc.object()), (v) => {
          const r = didToJwk(v);
          expect(r.ok).toBe(false);
          expect(reason(r)).toBe('invalid_did');
        }),
        { numRuns: RUNS },
      );
    });

    it('jwkToDid returns invalid_jwk for invalid public JWKs', () => {
      const invalid = fc.oneof(
        fc.oneof(fc.constant(null), fc.integer(), fc.string(), fc.array(fc.integer())),
        fc.tuple(publicJwk, fc.constantFrom('kty', 'x', 'y')).map(([jwk, k]) => {
          const copy: Record<string, unknown> = { ...jwk };
          delete copy[k];
          return copy;
        }),
        fc.tuple(publicJwk, privateMember, fc.string({ minLength: 1, maxLength: 10 })).map(([jwk, m, v]) => ({ ...jwk, [m]: v })),
      );
      fc.assert(
        fc.property(invalid, (jwk) => {
          const r = jwkToDid(jwk);
          expect(r.ok).toBe(false);
          expect(reason(r)).toBe('invalid_jwk');
        }),
        { numRuns: RUNS },
      );
    });
  });
});
