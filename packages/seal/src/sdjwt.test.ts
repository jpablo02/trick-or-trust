import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { issueCredential, newCredentialId, presentCredential, verifyToken } from './sdjwt.js';
import type { PrivateJwk, PublicJwk } from './types.js';

async function newKey(): Promise<{ priv: PrivateJwk; pub: PublicJwk }> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  const priv = { kty: 'EC', crv: 'P-256', x: jwk.x!, y: jwk.y!, d: jwk.d! } as PrivateJwk;
  return { priv, pub: { kty: 'EC', crv: 'P-256', x: priv.x, y: priv.y } };
}

const NOW = 1_800_000_000_000;
const EXP = NOW + 3_600_000;
const ISS = 'https://registry.example';

describe('sdjwt adapter', () => {
  let issuer: Awaited<ReturnType<typeof newKey>>;
  let holder: Awaited<ReturnType<typeof newKey>>;
  let other: Awaited<ReturnType<typeof newKey>>;
  let credential: string;
  const resolve = (iss: string | undefined) => (iss === ISS ? issuer.pub : undefined);

  beforeAll(async () => {
    issuer = await newKey();
    holder = await newKey();
    other = await newKey();
    credential = (
      await issueCredential({
        issuerKey: issuer.priv,
        vct: 'urn:test:1',
        iss: ISS,
        sub: 'did:jwk:abc',
        issuedAt: NOW,
        expiresAt: EXP,
        cnf: holder.pub,
        claims: { name: 'Ada', email: 'ada@example.com' },
        disclosable: ['name', 'email'],
      })
    ).credential;
  });

  it('issues and verifies, converting ms to seconds and back', async () => {
    const out = await verifyToken({ token: credential, resolveIssuerKey: resolve, now: NOW, vct: 'urn:test:1' });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.claims['exp']).toBe(EXP / 1000);
    expect(out.value.expiresAt).toBe(EXP);
    expect(out.value.issuedAt).toBe(NOW);
    expect(out.value.claims['name']).toBe('Ada');
  });

  it('rounds sub-second expiry down', async () => {
    const { credential: c } = await issueCredential({
      issuerKey: issuer.priv, vct: 'urn:test:1', iss: ISS, sub: 's', issuedAt: NOW, expiresAt: EXP + 999,
    });
    const out = await verifyToken({ token: c, resolveIssuerKey: resolve, now: NOW });
    expect(out.ok && out.value.expiresAt).toBe(EXP);
  });

  it('rejects a signature from another key', async () => {
    const out = await verifyToken({ token: credential, resolveIssuerKey: () => other.pub, now: NOW });
    expect(out).toEqual({ ok: false, kind: 'signature' });
  });

  it('rejects an unknown issuer', async () => {
    const out = await verifyToken({ token: credential, resolveIssuerKey: () => undefined, now: NOW });
    expect(out).toEqual({ ok: false, kind: 'signature' });
  });

  it('treats the exact expiry instant as expired', async () => {
    expect(await verifyToken({ token: credential, resolveIssuerKey: resolve, now: EXP - 1000 })).toMatchObject({ ok: true });
    expect(await verifyToken({ token: credential, resolveIssuerKey: resolve, now: EXP })).toEqual({ ok: false, kind: 'expired' });
    expect(await verifyToken({ token: credential, resolveIssuerKey: resolve, now: EXP + 86_400_000 })).toEqual({ ok: false, kind: 'expired' });
  });

  it('reports a bad signature before expiry', async () => {
    const out = await verifyToken({ token: credential, resolveIssuerKey: () => other.pub, now: EXP + 1000 });
    expect(out).toEqual({ ok: false, kind: 'signature' });
  });

  it('returns malformed for garbage and never throws', async () => {
    for (const token of ['', 'abc', '~~~', 'a.b.c~']) {
      const out = await verifyToken({ token, resolveIssuerKey: resolve, now: NOW });
      expect(out.ok).toBe(false);
    }
  });

  it('rejects a vct mismatch', async () => {
    const out = await verifyToken({ token: credential, resolveIssuerKey: resolve, now: NOW, vct: 'urn:other' });
    expect(out.ok).toBe(false);
  });

  it('presents only the chosen claims', async () => {
    const p = await presentCredential({ credential, disclose: ['name'] });
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const out = await verifyToken({ token: p.value, resolveIssuerKey: resolve, now: NOW });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.claims['name']).toBe('Ada');
    expect(out.value.claims).not.toHaveProperty('email');
    expect(out.value.keyBinding).toBeUndefined();
  });

  it('presents with no disclosures', async () => {
    const p = await presentCredential({ credential, disclose: [] });
    expect(p.ok && p.value.includes('ada@example.com')).toBe(false);
    if (!p.ok) return;
    const out = await verifyToken({ token: p.value, resolveIssuerKey: resolve, now: NOW });
    expect(out.ok && out.value.claims).not.toHaveProperty('name');
  });

  it('returns claim_not_found for an unknown claim', async () => {
    expect(await presentCredential({ credential, disclose: ['nope'] })).toEqual({ ok: false, reason: 'claim_not_found' });
  });

  it('returns invalid_input for an unreadable credential', async () => {
    expect(await presentCredential({ credential: 'garbage', disclose: [] })).toEqual({ ok: false, reason: 'invalid_input' });
  });

  it('adds and verifies a KB-JWT bound to cnf.jwk', async () => {
    const p = await presentCredential({
      credential,
      disclose: ['name'],
      keyBinding: { key: holder.priv, nonce: 'n1', audience: 'aud1', issuedAt: NOW },
    });
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const out = await verifyToken({ token: p.value, resolveIssuerKey: resolve, now: NOW, requireKeyBinding: true });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.keyBinding).toEqual({ issuedAt: NOW, audience: 'aud1', nonce: 'n1' });
  });

  it('rejects a KB-JWT signed by another key', async () => {
    const p = await presentCredential({
      credential,
      disclose: [],
      keyBinding: { key: other.priv, nonce: 'n1', audience: 'aud1', issuedAt: NOW },
    });
    if (!p.ok) throw new Error('present failed');
    const out = await verifyToken({ token: p.value, resolveIssuerKey: resolve, now: NOW, requireKeyBinding: true });
    expect(out).toEqual({ ok: false, kind: 'kb_invalid' });
  });

  it('reports a missing KB-JWT when required', async () => {
    const p = await presentCredential({ credential, disclose: [] });
    if (!p.ok) throw new Error('present failed');
    const out = await verifyToken({ token: p.value, resolveIssuerKey: resolve, now: NOW, requireKeyBinding: true });
    expect(out).toEqual({ ok: false, kind: 'kb_missing' });
  });
});

describe('credential ids', () => {
  it('are 128-bit base64url and distinct', () => {
    const ids = new Set(Array.from({ length: 200 }, () => newCredentialId()));
    expect(ids.size).toBe(200);
    for (const id of ids) {
      expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    }
  });

  it('retries a local repeat at most 3 times', () => {
    const taken = newCredentialId();
    let calls = 0;
    const seq = [taken, taken, 'fresh-id-' + Math.random()];
    expect(newCredentialId(() => seq[calls++]!)).toBe(seq[2]);
    calls = 0;
    expect(() => newCredentialId(() => (calls++, taken))).toThrow();
    expect(calls).toBe(3);
  });
});
