import { createHash } from 'node:crypto';
import { base64url, exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { decodeJwtSegment, randomBytes, sha256, signEs256, verifyEs256 } from './platform.js';
import type { PrivateJwk, PublicJwk } from './types.js';

async function newKey(): Promise<{ priv: PrivateJwk; pub: PublicJwk }> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  const priv = { kty: 'EC', crv: 'P-256', x: jwk.x!, y: jwk.y!, d: jwk.d! } as PrivateJwk;
  return { priv, pub: { kty: 'EC', crv: 'P-256', x: priv.x, y: priv.y } };
}

const hex = (b: Uint8Array): string => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const segmentOf = (text: string): string => base64url.encode(new TextEncoder().encode(text));

describe('platform', () => {
  describe('sha256', () => {
    it('matches the known vectors', async () => {
      expect(hex(await sha256(''))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
      expect(hex(await sha256('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    });

    it('hashes bytes and strings alike and matches node:crypto', async () => {
      const text = 'héllo ☃';
      const expected = createHash('sha256').update(text).digest();
      expect(hex(await sha256(text))).toBe(hex(expected));
      expect(hex(await sha256(new TextEncoder().encode(text)))).toBe(hex(expected));
    });
  });

  describe('randomBytes', () => {
    it('returns the requested length and differs between calls', () => {
      expect(randomBytes(0)).toHaveLength(0);
      expect(randomBytes(16)).toHaveLength(16);
      expect(hex(randomBytes(16))).not.toBe(hex(randomBytes(16)));
    });
  });

  describe('ES256', () => {
    let a: Awaited<ReturnType<typeof newKey>>;
    let b: Awaited<ReturnType<typeof newKey>>;
    beforeAll(async () => {
      a = await newKey();
      b = await newKey();
    });

    it('round-trips and produces a 64-byte P1363 signature', async () => {
      const sig = await signEs256('header.payload', a.priv);
      expect(base64url.decode(sig)).toHaveLength(64);
      expect(await verifyEs256('header.payload', sig, a.pub)).toBe(true);
    });

    it('rejects a tampered message, a tampered signature and another key', async () => {
      const sig = await signEs256('header.payload', a.priv);
      expect(await verifyEs256('header.payloaD', sig, a.pub)).toBe(false);
      const bytes = base64url.decode(sig);
      bytes[0] = (bytes[0] ?? 0) ^ 1;
      expect(await verifyEs256('header.payload', base64url.encode(bytes), a.pub)).toBe(false);
      expect(await verifyEs256('header.payload', sig, b.pub)).toBe(false);
    });

    it('returns false for wrong-length or malformed signatures', async () => {
      const sig = await signEs256('m', a.priv);
      const bytes = base64url.decode(sig);
      expect(await verifyEs256('m', base64url.encode(bytes.slice(0, 63)), a.pub)).toBe(false);
      expect(await verifyEs256('m', base64url.encode(new Uint8Array(65)), a.pub)).toBe(false);
      expect(await verifyEs256('m', '', a.pub)).toBe(false);
      expect(await verifyEs256('m', '!!not base64url!!', a.pub)).toBe(false);
    });

    it('returns false for an invalid JWK and never throws', async () => {
      const sig = await signEs256('m', a.priv);
      const bad = { kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'AAAA' } as PublicJwk;
      expect(await verifyEs256('m', sig, bad)).toBe(false);
      expect(await verifyEs256('m', sig, undefined as never)).toBe(false);
    });

    it('signEs256 rejects an invalid private key', async () => {
      const bad = { ...a.priv, d: 'AAAA' } as PrivateJwk;
      await expect(signEs256('m', bad)).rejects.toBeDefined();
    });

    it('verifies signatures made by node:crypto-compatible JWS (jose)', async () => {
      const { CompactSign, importJWK } = await import('jose');
      const jws = await new CompactSign(new TextEncoder().encode('{"a":1}'))
        .setProtectedHeader({ alg: 'ES256' })
        .sign(await importJWK(a.priv, 'ES256'));
      const [h, p, s] = jws.split('.') as [string, string, string];
      expect(await verifyEs256(`${h}.${p}`, s, a.pub)).toBe(true);
    });
  });

  describe('decodeJwtSegment', () => {
    it('returns plain objects, including non-ASCII UTF-8', () => {
      expect(decodeJwtSegment(segmentOf('{"a":1}'))).toEqual({ a: 1 });
      const obj = { name: 'Ñandú ☃ 🎃' };
      expect(decodeJwtSegment(segmentOf(JSON.stringify(obj)))).toEqual(obj);
    });

    it('returns undefined for non-objects, bad JSON, bad base64url and undefined', () => {
      for (const text of ['[1]', '"s"', '1', 'null', 'true', '{bad', '']) {
        expect(decodeJwtSegment(segmentOf(text)), text).toBeUndefined();
      }
      expect(decodeJwtSegment('!!!')).toBeUndefined();
      expect(decodeJwtSegment(undefined)).toBeUndefined();
    });
  });
});
