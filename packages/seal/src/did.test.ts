import { describe, expect, it } from 'vitest';
import { didToJwk, isPublicJwk, jwkToDid } from './did.js';

const X = 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU';
const Y = 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0';
const JWK = { kty: 'EC', crv: 'P-256', x: X, y: Y };

const enc = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
const didOf = (obj: unknown) => `did:jwk:${enc(JSON.stringify(obj))}`;

describe('isPublicJwk', () => {
  it('accepts a P-256 public JWK', () => {
    expect(isPublicJwk(JWK)).toBe(true);
  });
  it('rejects private members, wrong curve/type, missing members and non-objects', () => {
    expect(isPublicJwk({ ...JWK, d: X })).toBe(false);
    expect(isPublicJwk({ ...JWK, crv: 'P-384' })).toBe(false);
    expect(isPublicJwk({ ...JWK, kty: 'OKP' })).toBe(false);
    expect(isPublicJwk({ kty: 'EC', crv: 'P-256', x: X })).toBe(false);
    expect(isPublicJwk({ crv: 'P-256', x: X, y: Y })).toBe(false);
    expect(isPublicJwk(null)).toBe(false);
    expect(isPublicJwk([])).toBe(false);
    expect(isPublicJwk('x')).toBe(false);
  });
});

describe('jwkToDid', () => {
  it('encodes the canonical member set in order crv, kty, x, y', () => {
    const r = jwkToDid({ ...JWK, kid: 'k1', alg: 'ES256' });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.startsWith('did:jwk:')).toBe(true);
      const json = Buffer.from(r.value.slice(8), 'base64url').toString('utf8');
      expect(json).toBe(JSON.stringify({ crv: 'P-256', kty: 'EC', x: X, y: Y }));
    }
  });
  it('returns invalid_jwk for invalid input', () => {
    expect(jwkToDid({ ...JWK, d: X })).toEqual({ ok: false, reason: 'invalid_jwk' });
    expect(jwkToDid({ crv: 'P-256', x: X, y: Y })).toEqual({ ok: false, reason: 'invalid_jwk' });
    expect(jwkToDid(undefined)).toEqual({ ok: false, reason: 'invalid_jwk' });
  });
});

describe('didToJwk', () => {
  it('round-trips', () => {
    const d = jwkToDid(JWK);
    expect(d.ok).toBe(true);
    if (d.ok) expect(didToJwk(d.value)).toEqual({ ok: true, value: JWK });
  });
  it.each([
    ['empty', ''],
    ['no prefix', enc(JSON.stringify(JWK))],
    ['empty payload', 'did:jwk:'],
    ['bad base64url', 'did:jwk:!!!'],
    ['padded base64', `did:jwk:${Buffer.from(JSON.stringify(JWK)).toString('base64')}=`],
    ['not JSON', `did:jwk:${enc('nope')}`],
    ['JSON array', didOf([JWK])],
    ['JSON string', didOf('x')],
    ['private members', didOf({ ...JWK, d: X })],
    ['wrong curve', didOf({ ...JWK, crv: 'P-384' })],
    ['over 4096 chars', `did:jwk:${'A'.repeat(4090)}`],
  ])('rejects %s with invalid_did', (_n, input) => {
    expect(didToJwk(input)).toEqual({ ok: false, reason: 'invalid_did' });
  });
  it('rejects non-string input', () => {
    expect(didToJwk(42)).toEqual({ ok: false, reason: 'invalid_did' });
  });
});
