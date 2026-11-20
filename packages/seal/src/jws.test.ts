import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { signJws, verifyJws } from './jws.js';
import type { PrivateJwk, PublicJwk } from './types.js';

const enc = new TextEncoder();
const dec = new TextDecoder();

async function newKey(): Promise<{ priv: PrivateJwk; pub: PublicJwk }> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  const priv = { kty: 'EC', crv: 'P-256', x: jwk.x!, y: jwk.y!, d: jwk.d! } as PrivateJwk;
  return { priv, pub: { kty: 'EC', crv: 'P-256', x: priv.x, y: priv.y } };
}

describe('jws', () => {
  let a: Awaited<ReturnType<typeof newKey>>;
  let b: Awaited<ReturnType<typeof newKey>>;
  beforeAll(async () => {
    a = await newKey();
    b = await newKey();
  });

  it('signs and verifies, returning header and payload', async () => {
    const signed = await signJws(a.priv, enc.encode('hello'), { typ: 'test+jws' });
    expect(signed.ok).toBe(true);
    if (!signed.ok) return;
    const verified = await verifyJws(signed.value, a.pub);
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(dec.decode(verified.value.payload)).toBe('hello');
    expect(verified.value.header).toEqual({ alg: 'ES256', typ: 'test+jws' });
  });

  it('rejects a signature from another key', async () => {
    const signed = await signJws(a.priv, enc.encode('x'));
    if (!signed.ok) throw new Error('sign failed');
    expect(await verifyJws(signed.value, b.pub)).toEqual({ ok: false, reason: 'invalid_signature' });
  });

  it('rejects a tampered payload', async () => {
    const signed = await signJws(a.priv, enc.encode('x'));
    if (!signed.ok) throw new Error('sign failed');
    const [h, , s] = signed.value.split('.');
    const forged = `${h}.${Buffer.from('y').toString('base64url')}.${s}`;
    expect(await verifyJws(forged, a.pub)).toEqual({ ok: false, reason: 'invalid_signature' });
  });

  it('rejects malformed tokens without throwing', async () => {
    for (const bad of ['', 'abc', 'a.b.c', '..']) {
      expect(await verifyJws(bad, a.pub)).toEqual({ ok: false, reason: 'invalid_signature' });
    }
  });

  it('rejects a token with a non-ES256 algorithm', async () => {
    const h = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
    const p = Buffer.from('x').toString('base64url');
    expect(await verifyJws(`${h}.${p}.`, a.pub)).toEqual({ ok: false, reason: 'invalid_signature' });
  });

  it('returns invalid_jwk for unusable keys', async () => {
    const bad = { kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'AAAA', d: 'AAAA' } as PrivateJwk;
    expect(await signJws(bad, enc.encode('x'))).toEqual({ ok: false, reason: 'invalid_jwk' });
    const signed = await signJws(a.priv, enc.encode('x'));
    if (!signed.ok) throw new Error('sign failed');
    const badPub = { kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'AAAA' } as PublicJwk;
    expect(await verifyJws(signed.value, badPub)).toEqual({ ok: false, reason: 'invalid_jwk' });
  });

  it('forces alg to ES256 even if the caller passes another', async () => {
    const signed = await signJws(a.priv, enc.encode('x'), { alg: 'none' });
    if (!signed.ok) throw new Error('sign failed');
    const verified = await verifyJws(signed.value, a.pub);
    expect(verified.ok && verified.value.header['alg']).toBe('ES256');
  });
});
