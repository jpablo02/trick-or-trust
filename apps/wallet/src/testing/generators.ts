import fc from 'fast-check';
import { jwkToDid, type Challenge, type Did } from '@trick-or-trust/seal';

const B64URL_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Unpadded base64url string of exactly `length` characters. */
export const base64urlString = (length: number): fc.Arbitrary<string> =>
  fc
    .array(fc.integer({ min: 0, max: 63 }), { minLength: length, maxLength: length })
    .map((idx) => idx.map((i) => B64URL_CHARS[i]).join(''));

/** A well-formed `did:jwk:` identifier (P-256 shape; the point need not be on the curve). */
export const didArb: fc.Arbitrary<Did> = fc
  .tuple(base64urlString(43), base64urlString(43))
  .map(([x, y]) => {
    const did = jwkToDid({ kty: 'EC', crv: 'P-256', x, y });
    if (!did.ok) throw new Error('generator produced an invalid did:jwk');
    return did.value;
  });

/** Pre-authorized code: opaque, URL-safe. */
export const preAuthorizedCodeArb: fc.Arbitrary<string> = fc
  .integer({ min: 16, max: 64 })
  .chain(base64urlString);

export interface TestOffer {
  credential_issuer: string;
  credential_configuration_ids: ['PersonCredential'];
  grants: {
    'urn:ietf:params:oauth:grant-type:pre-authorized_code': { 'pre-authorized_code': string };
  };
}

export const issuerOriginArb: fc.Arbitrary<string> = fc
  .tuple(
    fc.constantFrom('https'),
    fc.stringMatching(/^[a-z][a-z0-9]{2,15}$/),
    fc.constantFrom('com', 'org', 'dev', 'example'),
  )
  .map(([scheme, host, tld]) => `${scheme}://${host}.${tld}`);

/** A credential offer in the shape the Wallet accepts. */
export const offerArb: fc.Arbitrary<TestOffer> = fc
  .tuple(issuerOriginArb, preAuthorizedCodeArb)
  .map(([credential_issuer, code]) => ({
    credential_issuer,
    credential_configuration_ids: ['PersonCredential'],
    grants: {
      'urn:ietf:params:oauth:grant-type:pre-authorized_code': { 'pre-authorized_code': code },
    },
  }));

/** Challenge as defined by the Seal. `expiresAt` is epoch milliseconds. */
export const challengeArb = (nowMs: number): fc.Arbitrary<Challenge> =>
  fc.record({
    nonce: base64urlString(22),
    audience: fc.oneof(didArb, issuerOriginArb),
    purpose: fc.constantFrom('owner_check', 'binding', 'mandate', 'revocation'),
    expiresAt: fc.integer({ min: nowMs + 1_000, max: nowMs + 300_000 }),
  });

/** Revocation identifier: opaque, URL-safe string. */
export const revocationIdArb: fc.Arbitrary<string> = fc
  .integer({ min: 8, max: 43 })
  .chain(base64urlString);
