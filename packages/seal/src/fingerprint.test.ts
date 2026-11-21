import { describe, expect, it } from 'vitest';
import { ownerFingerprint } from './fingerprint.js';

const X = 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU';
const Y = 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0';
const enc = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
const didOf = (obj: unknown) => `did:jwk:${enc(JSON.stringify(obj))}`;
const DID = didOf({ crv: 'P-256', kty: 'EC', x: X, y: Y });

describe('ownerFingerprint', () => {
  it('matches the known answer (SHA-256 82759b8e60fc9614...)', async () => {
    expect(await ownerFingerprint(DID)).toEqual({ ok: true, value: '8275-9B8E-60FC-9614' });
  });

  it('is deterministic', async () => {
    expect(await ownerFingerprint(DID)).toEqual(await ownerFingerprint(DID));
  });

  it.each([
    ['not a string', 42],
    ['empty string', ''],
    ['wrong method', 'did:web:example.com'],
    ['empty payload', 'did:jwk:'],
    ['bad base64url', 'did:jwk:@@@'],
    ['private member', didOf({ crv: 'P-256', kty: 'EC', x: X, y: Y, d: X })],
  ])('rejects %s with invalid_did', async (_name, input) => {
    expect(await ownerFingerprint(input)).toEqual({ ok: false, reason: 'invalid_did' });
  });
});
