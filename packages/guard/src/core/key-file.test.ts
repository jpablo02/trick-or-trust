import { jwkToDid, type PublicJwk } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { parseKeyFile, printKeyFileV1, printKeyFileV2, type KeyFileV1, type KeyFileV2 } from './key-file.js';

const pub: PublicJwk = {
  kty: 'EC',
  crv: 'P-256',
  x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU',
  y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0',
};
const did = (() => {
  const r = jwkToDid(pub);
  if (!r.ok) throw new Error('did');
  return r.value;
})();
const v1: KeyFileV1 = { v: 1, privateJwk: { ...pub, d: 'jpsQnnGQmL-YBIffH1136cspYG6-0iY7X1fCE9-E9LI' } };
const v2: KeyFileV2 = { v: 2, protection: 'dpapi', did, publicJwk: pub, blob: 'AQIDBA==' };

describe('key-file', () => {
  it('round-trips V1 and V2, with a BOM too', () => {
    expect(parseKeyFile(printKeyFileV1(v1))).toEqual({ ok: true, value: v1 });
    expect(parseKeyFile(printKeyFileV2(v2))).toEqual({ ok: true, value: v2 });
    expect(parseKeyFile(`\uFEFF${printKeyFileV2(v2)}`)).toEqual({ ok: true, value: v2 });
  });

  it('prints V2 fields in order', () => {
    expect(Object.keys(JSON.parse(printKeyFileV2(v2)))).toEqual(['v', 'protection', 'did', 'publicJwk', 'blob']);
  });

  it('rejects malformed files', () => {
    const base = JSON.parse(printKeyFileV2(v2)) as Record<string, unknown>;
    const bad = [
      'not json',
      '[]',
      JSON.stringify({ ...base, v: 3 }),
      JSON.stringify({ ...base, protection: 'none' }),
      JSON.stringify({ ...base, did: 'did:jwk:abc' }),
      JSON.stringify({ ...base, blob: 'not base64!' }),
      JSON.stringify({ ...base, blob: undefined }),
      JSON.stringify({ ...base, publicJwk: { ...pub, crv: 'P-384' } }),
      JSON.stringify({ v: 1, privateJwk: pub }),
    ];
    for (const t of bad) expect(parseKeyFile(t)).toEqual({ ok: false, reason: 'malformed' });
  });
});
