import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { issueBinding, verifyBinding } from './binding.js';
import { jwkToDid } from './did.js';
import { emptyRevocationList, revoke } from './revocation.js';
import type { PrivateJwk, PublicJwk } from './types.js';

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
const DAY = 86_400_000;
const EXP = NOW + 30 * DAY;

describe('binding credential', () => {
  let owner: Awaited<ReturnType<typeof newKey>>;
  let agent: Awaited<ReturnType<typeof newKey>>;
  let credential: string;
  let id: string;

  const issue = (over: Record<string, unknown> = {}) =>
    issueBinding({ ownerKey: owner.priv, agentDid: agent.did, expiresAt: EXP, ...over } as never, { clock: () => NOW });
  const verify = (c: string, over: Record<string, unknown> = {}, now = NOW) =>
    verifyBinding({ credential: c, revocations: emptyRevocationList(), ...over }, { clock: () => now });

  beforeAll(async () => {
    owner = await newKey();
    agent = await newKey();
    const issued = await issue();
    if (!issued.ok) throw new Error('issue');
    credential = issued.value.credential;
    id = issued.value.id;
  });

  it('issues and verifies with owner issuer, agent subject and agent cnf', async () => {
    const out = await verify(credential);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.iss).toBe(owner.did);
    expect(out.value.sub).toBe(agent.did);
    expect(out.value.id).toBe(id);
    expect(out.value.exp).toBe(EXP / 1000);
    expect(out.value.cnf.jwk).toEqual(agent.pub);
  });

  it('rejects bad expiry and bad dids at issuance', async () => {
    expect(await issue({ expiresAt: NOW })).toEqual({ ok: false, reason: 'invalid_expiry' });
    expect(await issue({ expiresAt: NOW + 30 * DAY + 1 })).toEqual({ ok: false, reason: 'invalid_expiry' });
    expect(await issue({ agentDid: 'did:jwk:nope' })).toEqual({ ok: false, reason: 'invalid_did' });
    expect(await issue({ ownerKey: owner.pub })).toEqual({ ok: false, reason: 'invalid_did' });
  });

  it('rejects tampered, expired, revoked and unreadable input', async () => {
    const forged = credential.replace(/\.[^.~]+~/, '.AAAA~');
    expect(await verify(forged)).toEqual({ ok: false, reason: 'invalid_signature' });
    expect(await verify(credential, {}, EXP)).toEqual({ ok: false, reason: 'expired' });
    expect(await verify('garbage')).toEqual({ ok: false, reason: 'invalid_input' });
    expect(await verify(credential, { revocations: undefined })).toEqual({ ok: false, reason: 'revocation_unavailable' });
    const list = revoke(emptyRevocationList(), id);
    if (!list.ok) throw new Error('revoke');
    expect(await verify(credential, { revocations: list.value })).toEqual({ ok: false, reason: 'revoked' });
  });

  it('applies the precedence order', async () => {
    expect(await verify(credential, { revocations: undefined }, EXP)).toEqual({ ok: false, reason: 'expired' });
    const list = revoke(emptyRevocationList(), id);
    if (!list.ok) throw new Error('revoke');
    expect(await verify(credential, { revocations: list.value }, EXP)).toEqual({ ok: false, reason: 'expired' });
  });
});
