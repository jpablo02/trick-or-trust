import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { jwkToDid } from './did.js';
import { issueMandate, verifyMandate } from './mandate.js';
import { emptyRevocationList, revoke } from './revocation.js';
import type { MandateLimits, PrivateJwk, PublicJwk } from './types.js';

async function newKey(): Promise<{ priv: PrivateJwk; pub: PublicJwk; did: string }> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  const priv = { kty: 'EC', crv: 'P-256', x: jwk.x!, y: jwk.y!, d: jwk.d! } as PrivateJwk;
  const pub: PublicJwk = { kty: 'EC', crv: 'P-256', x: priv.x, y: priv.y };
  const did = jwkToDid(pub);
  if (!did.ok) throw new Error('did');
  return { priv, pub, did: did.value };
}

const NOW = 1_800_000_000_000;
const EXP = NOW + 3_600_000;
const LIMITS: MandateLimits = {
  action: 'book',
  counterparty: 'clinic',
  maxDurationMinutes: 60,
  notBefore: NOW,
  notAfter: NOW + 7_200_000,
};
const ctx = { clock: () => NOW };

describe('mandate credential', () => {
  let owner: Awaited<ReturnType<typeof newKey>>;
  let agent: Awaited<ReturnType<typeof newKey>>;
  let credential: string;
  let id: string;

  const verify = (c: string, over: Record<string, unknown> = {}, now = NOW) =>
    verifyMandate({ credential: c, revocations: emptyRevocationList(), ...over }, { clock: () => now });

  beforeAll(async () => {
    owner = await newKey();
    agent = await newKey();
    const issued = await issueMandate({ ownerKey: owner.priv, agentDid: agent.did, limits: LIMITS, expiresAt: EXP }, ctx);
    if (!issued.ok) throw new Error('issue');
    credential = issued.value.credential;
    id = issued.value.id;
  });

  it('issues and verifies, recording limits, cnf and subject', async () => {
    const out = await verify(credential);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.limits).toEqual(LIMITS);
    expect(out.value.sub).toBe(agent.did);
    expect(out.value.iss).toBe(owner.did);
    expect(out.value.cnf.jwk).toEqual(agent.pub);
    expect(out.value.id).toBe(id);
  });

  it('issues unique ids', async () => {
    const b = await issueMandate({ ownerKey: owner.priv, agentDid: agent.did, limits: LIMITS, expiresAt: EXP }, ctx);
    expect(b.ok && b.value.id !== id).toBe(true);
  });

  it('rejects bad limits, expiry and did at issuance', async () => {
    const base = { ownerKey: owner.priv, agentDid: agent.did, limits: LIMITS, expiresAt: EXP };
    const bad = { ok: false, reason: 'invalid_limits' };
    expect(await issueMandate({ ...base, limits: { ...LIMITS, maxDurationMinutes: 0 } }, ctx)).toEqual(bad);
    expect(await issueMandate({ ...base, limits: { ...LIMITS, maxDurationMinutes: 1441 } }, ctx)).toEqual(bad);
    expect(await issueMandate({ ...base, limits: { ...LIMITS, maxDurationMinutes: 1.5 } }, ctx)).toEqual(bad);
    expect(await issueMandate({ ...base, limits: { ...LIMITS, notAfter: LIMITS.notBefore } }, ctx)).toEqual(bad);
    expect(await issueMandate({ ...base, limits: { ...LIMITS, action: '' } }, ctx)).toEqual(bad);
    expect(await issueMandate({ ...base, limits: { ...LIMITS, counterparty: 'x'.repeat(257) } }, ctx)).toEqual(bad);
    expect(await issueMandate({ ...base, expiresAt: NOW }, ctx)).toEqual(bad);
    expect(await issueMandate({ ...base, expiresAt: LIMITS.notAfter + 1 }, ctx)).toEqual(bad);
    expect(await issueMandate({ ...base, agentDid: 'nope' }, ctx)).toEqual({ ok: false, reason: 'invalid_did' });
  });

  it('rejects wrong signature, expiry (exp and notAfter), revocation and unreadable input', async () => {
    const tampered = credential.replace(/^([^.]+)\.([^.]+)\./, (_m, h: string, p: string) => {
      const obj = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
      obj.limits.action = 'other';
      return `${h}.${Buffer.from(JSON.stringify(obj)).toString('base64url')}.`;
    });
    expect(await verify(tampered)).toEqual({ ok: false, reason: 'invalid_signature' });
    expect(await verify(credential, {}, EXP)).toEqual({ ok: false, reason: 'expired' });
    const short = await issueMandate(
      { ownerKey: owner.priv, agentDid: agent.did, limits: { ...LIMITS, notAfter: EXP }, expiresAt: EXP },
      ctx,
    );
    if (!short.ok) throw new Error('issue');
    expect(await verify(short.value.credential, {}, EXP - 1)).toMatchObject({ ok: true });
    expect(await verify(credential, { revocations: undefined })).toEqual({ ok: false, reason: 'revocation_unavailable' });
    const list = revoke(emptyRevocationList(), id);
    if (!list.ok) throw new Error('revoke');
    expect(await verify(credential, { revocations: list.value })).toEqual({ ok: false, reason: 'revoked' });
    expect(await verify('garbage')).toEqual({ ok: false, reason: 'invalid_input' });
  });

  it('applies the precedence order', async () => {
    expect(await verify(credential, { revocations: undefined }, EXP)).toEqual({ ok: false, reason: 'expired' });
    const list = revoke(emptyRevocationList(), id);
    if (!list.ok) throw new Error('revoke');
    expect(await verify(credential, { revocations: undefined }, EXP)).toEqual({ ok: false, reason: 'expired' });
    expect(await verify(credential, { revocations: list.value }, EXP)).toEqual({ ok: false, reason: 'expired' });
  });
});
