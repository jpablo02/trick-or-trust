import fc from 'fast-check';
import { base64url } from 'jose';
import { describe, expect, it } from 'vitest';
import { didToJwk, jwkToDid } from './did.js';
import { ownerFingerprint } from './fingerprint.js';
import { RUNS } from './testing/config.js';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'.split('');
const coordinate = fc.array(fc.constantFrom(...B64), { minLength: 43, maxLength: 43 }).map((c) => c.join(''));
const publicJwk = fc.record({ kty: fc.constant('EC'), crv: fc.constant('P-256'), x: coordinate, y: coordinate });
const privateMember = fc.constantFrom('d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k');

const encode = (value: unknown): string => `did:jwk:${base64url.encode(new TextEncoder().encode(JSON.stringify(value)))}`;

const wellFormedDid = publicJwk.map((jwk) => {
  const did = jwkToDid(jwk);
  if (!did.ok) throw new Error('generator produced an invalid jwk');
  return did.value as string;
});

const malformed = fc
  .oneof(
    fc.constant(''),
    fc.constant('did:jwk:'),
    fc.string({ maxLength: 50 }),
    fc.string({ minLength: 1, maxLength: 50 }).map((s) => `did:jwk:${s}`),
    fc.oneof(fc.array(fc.integer()), fc.integer(), fc.string(), fc.constant(null)).map(encode),
    fc.tuple(publicJwk, privateMember, fc.string({ minLength: 1, maxLength: 10 })).map(([jwk, m, v]) => encode({ ...jwk, [m]: v })),
    fc.tuple(publicJwk, fc.constantFrom('kty', 'crv', 'x', 'y')).map(([jwk, k]) => {
      const copy: Record<string, unknown> = { ...jwk };
      delete copy[k];
      return encode(copy);
    }),
    fc.integer({ min: 4100, max: 5000 }).map((n) => `did:jwk:${'A'.repeat(n)}`),
    fc.oneof(fc.integer(), fc.boolean(), fc.constant(null), fc.constant(undefined), fc.array(fc.string())),
  )
  .filter((input) => !didToJwk(input).ok);

describe('ownerFingerprint properties', () => {
  // Feature: guard, Property 45: Owner fingerprint format, determinism and rejection
  // **Validates: Requirements 23.3, 23.4, 23.5**
  it('Property 45: well-formed did:jwk gives a deterministic XXXX-XXXX-XXXX-XXXX upper-case hex fingerprint', async () => {
    await fc.assert(
      fc.asyncProperty(wellFormedDid, async (did) => {
        const first = await ownerFingerprint(did);
        const second = await ownerFingerprint(did);
        expect(first.ok).toBe(true);
        if (!first.ok) return;
        expect(first.value).toMatch(/^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
        expect(second).toEqual(first);
      }),
      { numRuns: Math.max(RUNS, 100) },
    );
  });

  // Feature: guard, Property 45: Owner fingerprint format, determinism and rejection
  // **Validates: Requirements 23.3, 23.4, 23.5**
  it('Property 45: input rejected by didToJwk fails with invalid_did and no fingerprint', async () => {
    await fc.assert(
      fc.asyncProperty(malformed, async (input) => {
        const result = await ownerFingerprint(input);
        expect(result.ok).toBe(false);
        expect(result).not.toHaveProperty('value');
        expect((result as { reason?: unknown }).reason).toBe('invalid_did');
      }),
      { numRuns: Math.max(RUNS, 100) },
    );
  });
});
