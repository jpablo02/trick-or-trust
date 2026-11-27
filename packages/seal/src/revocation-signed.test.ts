import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { signChallenge } from './challenge.js';
import { jwkToDid } from './did.js';
import { signJws } from './jws.js';
import {
  MAX_SIGNED_LIST_BYTES,
  MAX_SIGNED_LIST_IDS,
  REVOCATION_LIST_JWS_TYP,
  acceptRevocationList,
  signRevocationList,
  verifyRevocationList,
} from './revocation-signed.js';
import type { SignedRevocationList } from './revocation-signed.js';
import type { Did, PrivateJwk, Signer } from './types.js';

const NOW = 1_800_000_000_000;
const ctx = { clock: () => NOW };

async function makeOwner() {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const j = await exportJWK(privateKey);
  const key = { kty: 'EC', crv: 'P-256', x: j.x!, y: j.y!, d: j.d! } as PrivateJwk;
  const did = jwkToDid({ kty: key.kty, crv: key.crv, x: key.x, y: key.y });
  if (!did.ok) throw new Error('did');
  return { key, did: did.value };
}

describe('signed revocation list', () => {
  let a: Awaited<ReturnType<typeof makeOwner>>;
  let b: Awaited<ReturnType<typeof makeOwner>>;

  beforeAll(async () => {
    a = await makeOwner();
    b = await makeOwner();
  });

  const sign = async (ids: string[], version = 1) => {
    const r = await signRevocationList({ ownerKey: a.key, ownerDid: a.did, ids, version }, ctx);
    if (!r.ok) throw new Error(`sign ${r.reason}`);
    return r.value.jws;
  };

  it('round trips, sorting and de-duplicating ids', async () => {
    const jws = await sign(['b', 'a', 'b'], 3);
    const r = await verifyRevocationList({ jws, expectedOwner: a.did });
    expect(r).toEqual({
      ok: true,
      value: { list: { ids: ['a', 'b'] }, version: 3, iat: NOW / 1000, owner: a.did },
    });
  });

  it('signs through a Signer callback without a PrivateJwk', async () => {
    const { d: _d, ...publicJwk } = a.key;
    const signer: Signer = {
      publicJwk,
      sign: async (data) => {
        const { createSign } = await import('node:crypto');
        const s = createSign('SHA256').update(data).sign({ key: a.key as never, format: 'jwk', dsaEncoding: 'ieee-p1363' });
        return s.toString('base64url');
      },
    };
    const r = await signRevocationList({ ownerKey: signer, ownerDid: a.did, ids: ['x'], version: 1 }, ctx);
    expect(r.ok).toBe(true);
    if (r.ok) expect((await verifyRevocationList({ jws: r.value.jws, expectedOwner: a.did })).ok).toBe(true);
  });

  it('accepts exactly 1000 ids and refuses 1001 on both sides', async () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `id-${String(i).padStart(5, '0')}`);
    const ok = await sign(ids(MAX_SIGNED_LIST_IDS));
    expect((await verifyRevocationList({ jws: ok, expectedOwner: a.did })).ok).toBe(true);
    expect(
      await signRevocationList({ ownerKey: a.key, ownerDid: a.did, ids: ids(MAX_SIGNED_LIST_IDS + 1), version: 1 }, ctx),
    ).toEqual({ ok: false, reason: 'invalid_revocation_list' });
  });

  it('refuses to sign or verify a JWS over 96 KiB', async () => {
    const big = Array.from({ length: 600 }, (_, i) => `${i}-`.padEnd(256, 'x'));
    expect(await signRevocationList({ ownerKey: a.key, ownerDid: a.did, ids: big, version: 1 }, ctx)).toEqual({
      ok: false,
      reason: 'invalid_revocation_list',
    });
    expect(
      await verifyRevocationList({ jws: 'a'.repeat(MAX_SIGNED_LIST_BYTES + 1), expectedOwner: a.did }),
    ).toEqual({ ok: false, reason: 'invalid_revocation_list' });
  });

  it('rejects a bad version', async () => {
    for (const version of [0, -1, 1.5, Number.NaN, 2 ** 53]) {
      expect(await signRevocationList({ ownerKey: a.key, ownerDid: a.did, ids: [], version }, ctx)).toEqual({
        ok: false,
        reason: 'invalid_input',
      });
    }
  });

  it('does not verify for another owner DID', async () => {
    const jws = await sign(['a']);
    expect((await verifyRevocationList({ jws, expectedOwner: b.did })).ok).toBe(false);
  });

  it('refuses to sign when the key does not match the owner DID', async () => {
    const r = await signRevocationList({ ownerKey: b.key, ownerDid: a.did, ids: [], version: 1 }, ctx);
    expect(r).toEqual({ ok: false, reason: 'invalid_did' });
  });

  it('rejects a payload with iss of another owner even if signed by the expected key', async () => {
    const payload = new TextEncoder().encode(
      JSON.stringify({ v: 1, ids: [], version: 1, iat: 1, iss: b.did }),
    );
    const s = await signJws(a.key, payload, { typ: REVOCATION_LIST_JWS_TYP });
    if (!s.ok) throw new Error('sign');
    expect(await verifyRevocationList({ jws: s.value, expectedOwner: a.did })).toEqual({
      ok: false,
      reason: 'invalid_revocation_list',
    });
  });

  it('rejects unsorted ids and a wrong v', async () => {
    for (const body of [
      { v: 1, ids: ['b', 'a'], version: 1, iat: 1, iss: a.did },
      { v: 1, ids: ['a', 'a'], version: 1, iat: 1, iss: a.did },
      { v: 2, ids: [], version: 1, iat: 1, iss: a.did },
      { v: 1, ids: [], version: 0, iat: 1, iss: a.did },
      { v: 1, ids: [], version: 1, iat: 1.5, iss: a.did },
    ]) {
      const s = await signJws(a.key, new TextEncoder().encode(JSON.stringify(body)), {
        typ: REVOCATION_LIST_JWS_TYP,
      });
      if (!s.ok) throw new Error('sign');
      expect(await verifyRevocationList({ jws: s.value, expectedOwner: a.did })).toEqual({
        ok: false,
        reason: 'invalid_revocation_list',
      });
    }
  });

  it('a list payload with another typ fails, and a challenge does not verify as a list', async () => {
    const payload = new TextEncoder().encode(
      JSON.stringify({ v: 1, ids: [], version: 1, iat: 1, iss: a.did }),
    );
    const other = await signJws(a.key, payload, { typ: 'ttt-challenge+jws' });
    if (!other.ok) throw new Error('sign');
    expect(await verifyRevocationList({ jws: other.value, expectedOwner: a.did })).toEqual({
      ok: false,
      reason: 'invalid_input',
    });
    const c = await signChallenge({
      ownerKey: a.key,
      challenge: { nonce: 'n', audience: 'a', purpose: 'p', expiresAt: NOW + 1000 },
    });
    if (!c.ok) throw new Error('challenge');
    expect((await verifyRevocationList({ jws: c.value.jws, expectedOwner: a.did })).ok).toBe(false);
  });

  it('rejects a tampered byte in every part', async () => {
    const jws = await sign(['a', 'b']);
    const parts = jws.split('.');
    for (let p = 0; p < 3; p += 1) {
      const copy = [...parts];
      const s = copy[p] as string;
      const i = Math.floor(s.length / 2);
      copy[p] = s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1);
      expect((await verifyRevocationList({ jws: copy.join('.'), expectedOwner: a.did })).ok).toBe(false);
    }
  });

  it('never throws on garbage input', async () => {
    for (const args of [null, undefined, {}, { jws: 1, expectedOwner: a.did }, { jws: 'x.y.z', expectedOwner: 'nope' }]) {
      const r = await verifyRevocationList(args as never);
      expect(r.ok).toBe(false);
    }
  });

  describe('acceptRevocationList', () => {
    const entry = (version: number, ids: string[]): SignedRevocationList => ({
      list: { ids },
      version,
      iat: 1,
      owner: a.did as Did,
    });
    it('accepts with no cache or a higher version', () => {
      expect(acceptRevocationList(undefined, entry(1, []))).toEqual({ kind: 'accept' });
      expect(acceptRevocationList(entry(1, []), entry(2, []))).toEqual({ kind: 'accept' });
    });
    it('reports the same version and content as unchanged', () => {
      expect(acceptRevocationList(entry(2, ['a']), entry(2, ['a']))).toEqual({ kind: 'unchanged' });
    });
    it('reports a lower version, or the same version with other content, as rollback', () => {
      expect(acceptRevocationList(entry(2, ['a']), entry(1, ['a']))).toEqual({ kind: 'rollback' });
      expect(acceptRevocationList(entry(2, ['a']), entry(2, []))).toEqual({ kind: 'rollback' });
    });
  });
});
