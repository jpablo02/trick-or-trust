import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { jwkToDid } from './did.js';
import { createPersonPresentation, issuePersonCredential, verifyPersonPresentation } from './person.js';
import { emptyRevocationList, revoke } from './revocation.js';
import { issueCredential } from './sdjwt.js';
import type { PrivateJwk, PublicJwk } from './types.js';

async function newKey(): Promise<{ priv: PrivateJwk; pub: PublicJwk }> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  const priv = { kty: 'EC', crv: 'P-256', x: jwk.x!, y: jwk.y!, d: jwk.d! } as PrivateJwk;
  return { priv, pub: { kty: 'EC', crv: 'P-256', x: priv.x, y: priv.y } };
}

const NOW = 1_800_000_000_000;
const EXP = NOW + 3_600_000;
const ISSUER = 'https://registry.example';
const ctx = { clock: () => NOW };

describe('person credential', () => {
  let registry: Awaited<ReturnType<typeof newKey>>;
  let other: Awaited<ReturnType<typeof newKey>>;
  let ownerDid: string;
  let credential: string;
  let presentation: string;

  const verify = (p: string, over: Record<string, unknown> = {}, now = NOW) =>
    verifyPersonPresentation(
      { presentation: p, registryKey: registry.pub, registryIssuer: ISSUER, revocations: emptyRevocationList(), ...over },
      { clock: () => now },
    );

  beforeAll(async () => {
    registry = await newKey();
    other = await newKey();
    const owner = await newKey();
    const did = jwkToDid(owner.pub);
    if (!did.ok) throw new Error('did');
    ownerDid = did.value;
    const issued = await issuePersonCredential(
      { registryKey: registry.priv, ownerDid, claims: { name: 'Ada', email: 'ada@example.com' }, expiresAt: EXP, registryIssuer: ISSUER },
      ctx,
    );
    if (!issued.ok) throw new Error('issue');
    credential = issued.value.credential;
    const pres = await createPersonPresentation({ credential });
    if (!pres.ok) throw new Error('present');
    presentation = pres.value.presentation;
  });

  it('issues, presents only the name and verifies', async () => {
    const out = await verify(presentation);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.disclosed).toEqual({ name: 'Ada' });
    expect(out.value.claims.sub).toBe(ownerDid);
    expect(out.value.claims.exp).toBe(EXP / 1000);
    expect(presentation.endsWith('~')).toBe(true);
  });

  it('issues unique ids', async () => {
    const a = await issuePersonCredential({ registryKey: registry.priv, ownerDid, claims: { name: 'A' }, expiresAt: EXP }, ctx);
    const b = await issuePersonCredential({ registryKey: registry.priv, ownerDid, claims: { name: 'A' }, expiresAt: EXP }, ctx);
    expect(a.ok && b.ok && a.value.id !== b.value.id).toBe(true);
  });

  it('rejects bad issuance input', async () => {
    const base = { registryKey: registry.priv, ownerDid, claims: { name: 'Ada' }, expiresAt: EXP };
    expect(await issuePersonCredential({ ...base, expiresAt: NOW }, ctx)).toEqual({ ok: false, reason: 'invalid_expiry' });
    expect(await issuePersonCredential({ ...base, ownerDid: 'nope' }, ctx)).toEqual({ ok: false, reason: 'invalid_input' });
    expect(await issuePersonCredential({ ...base, claims: {} as never }, ctx)).toEqual({ ok: false, reason: 'invalid_input' });
    expect(await issuePersonCredential({ ...base, registryKey: registry.pub as never }, ctx)).toEqual({ ok: false, reason: 'invalid_input' });
  });

  it('refuses to present a credential that is unreadable or has no name', async () => {
    expect(await createPersonPresentation({ credential: 'garbage' })).toEqual({ ok: false, reason: 'invalid_input' });
    const noName = await issueCredential({
      issuerKey: registry.priv, vct: 'urn:trickortrust:person:1', iss: ISSUER, sub: ownerDid,
      issuedAt: NOW, expiresAt: EXP, claims: { email: 'a@b.c' }, disclosable: ['email'],
    });
    expect(await createPersonPresentation({ credential: noName.credential })).toEqual({ ok: false, reason: 'invalid_input' });
  });

  it('rejects a wrong key, an untrusted issuer, expiry, revocation and missing list', async () => {
    expect(await verify(presentation, { registryKey: other.pub })).toEqual({ ok: false, reason: 'invalid_signature' });
    expect(await verify(presentation, { registryIssuer: 'https://evil.example' })).toEqual({ ok: false, reason: 'untrusted_issuer' });
    expect(await verify(presentation, {}, EXP)).toEqual({ ok: false, reason: 'expired' });
    expect(await verify(presentation, { revocations: undefined })).toEqual({ ok: false, reason: 'revocation_unavailable' });
    expect(await verify('garbage')).toEqual({ ok: false, reason: 'invalid_input' });
    const issued = await issuePersonCredential(
      { registryKey: registry.priv, ownerDid, claims: { name: 'B' }, expiresAt: EXP, registryIssuer: ISSUER },
      ctx,
    );
    if (!issued.ok) throw new Error('issue');
    const pres = await createPersonPresentation({ credential: issued.value.credential });
    if (!pres.ok) throw new Error('present');
    const list = revoke(emptyRevocationList(), issued.value.id);
    if (!list.ok) throw new Error('revoke');
    expect(await verify(pres.value.presentation, { revocations: list.value })).toEqual({ ok: false, reason: 'revoked' });
  });

  it('applies the precedence order', async () => {
    expect(await verify(presentation, { registryKey: other.pub, registryIssuer: 'x' }, EXP)).toEqual({ ok: false, reason: 'invalid_signature' });
    expect(await verify(presentation, { registryIssuer: 'x', revocations: undefined }, EXP)).toEqual({ ok: false, reason: 'untrusted_issuer' });
    expect(await verify(presentation, { revocations: undefined }, EXP)).toEqual({ ok: false, reason: 'expired' });
  });
});
