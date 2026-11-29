import { CompactSign, exportJWK, generateKeyPair, importJWK } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { BINDING_VCT, issueBinding, verifyBinding } from './binding.js';
import { jwkToDid } from './did.js';
import { issueMandate, MANDATE_VCT, verifyMandate } from './mandate.js';
import { issuePersonCredential, PERSON_VCT, verifyPersonPresentation } from './person.js';
import { emptyRevocationList, revoke } from './revocation.js';
import type { MandateLimits, PrivateJwk, PublicJwk, RevocationList } from './types.js';

type Key = { priv: PrivateJwk; pub: PublicJwk; did: string };

async function newKey(): Promise<Key> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  const priv = { kty: 'EC', crv: 'P-256', x: jwk.x!, y: jwk.y!, d: jwk.d! } as PrivateJwk;
  const pub: PublicJwk = { kty: 'EC', crv: 'P-256', x: priv.x, y: priv.y };
  const did = jwkToDid(pub);
  if (!did.ok) throw new Error('did');
  return { priv, pub, did: did.value };
}

/** Signs an arbitrary payload as an SD-JWT VC without disclosures, to build credentials with missing claims. */
async function craft(key: Key, payload: Record<string, unknown>): Promise<string> {
  const k = await importJWK(key.priv, 'ES256');
  const jws = await new CompactSign(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: 'ES256', typ: 'dc+sd-jwt' })
    .sign(k);
  return `${jws}~`;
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
const issueCtx = { clock: () => NOW };
const at = (now: number) => ({ clock: () => now });
const throwingClock = {
  clock: (): number => {
    throw new Error('clock down');
  },
};
const nonNumberClock = { clock: () => Number.NaN };
const VERIFICATION_ERROR = { ok: false, reason: 'verification_error' };

/** A revocation source whose read always throws. */
const throwingRevocations = {
  get ids(): string[] {
    throw new Error('revocation source down');
  },
} as unknown as RevocationList;

describe('credential verification examples', () => {
  let registry: Key;
  let owner: Key;
  let agent: Key;
  let person: { credential: string; id: string };
  let binding: { credential: string; id: string };
  let mandate: { credential: string; id: string };

  beforeAll(async () => {
    registry = await newKey();
    owner = await newKey();
    agent = await newKey();
    const p = await issuePersonCredential(
      { registryKey: registry.priv, ownerDid: owner.did, claims: { name: 'Ada' }, expiresAt: EXP },
      issueCtx,
    );
    const b = await issueBinding({ ownerKey: owner.priv, agentDid: agent.did, expiresAt: EXP }, issueCtx);
    const m = await issueMandate(
      { ownerKey: owner.priv, agentDid: agent.did, limits: LIMITS, expiresAt: EXP },
      issueCtx,
    );
    if (!p.ok || !b.ok || !m.ok) throw new Error('issue');
    person = p.value;
    binding = b.value;
    mandate = m.value;
  });

  const verifyPerson = (presentation: string, over: Record<string, unknown> = {}, ctx = at(NOW)) =>
    verifyPersonPresentation(
      {
        presentation,
        registryKey: registry.pub,
        registryIssuer: registry.did,
        revocations: emptyRevocationList(),
        ...over,
      } as never,
      ctx,
    );
  const verifyB = (credential: string, over: Record<string, unknown> = {}, ctx = at(NOW)) =>
    verifyBinding({ credential, revocations: emptyRevocationList(), ...over } as never, ctx);
  const verifyM = (credential: string, over: Record<string, unknown> = {}, ctx = at(NOW)) =>
    verifyMandate({ credential, revocations: emptyRevocationList(), ...over } as never, ctx);

  const revokedWith = (id: string): RevocationList => {
    const r = revoke(emptyRevocationList(), id);
    if (!r.ok) throw new Error('revoke');
    return r.value;
  };

  describe('valid baseline', () => {
    it('verifies all three credentials', async () => {
      expect(await verifyPerson(person.credential)).toMatchObject({ ok: true });
      expect(await verifyB(binding.credential)).toMatchObject({ ok: true });
      expect(await verifyM(mandate.credential)).toMatchObject({ ok: true });
    });
  });

  describe('missing claims (3.3, 4.9, 5.10)', () => {
    const base = (vct: string, iss: string, sub: string) => ({
      vct,
      iss,
      sub,
      jti: 'id-1',
      iat: Math.floor(NOW / 1000),
      exp: Math.floor(EXP / 1000),
    });

    it('person: each missing required claim is invalid_input', async () => {
      const full = base(PERSON_VCT, registry.did, owner.did);
      for (const claim of ['iss', 'sub', 'jti', 'iat', 'exp', 'vct'] as const) {
        const { [claim]: _omit, ...rest } = full;
        const token = await craft(registry, rest);
        expect(await verifyPerson(token), `missing ${claim}`).toEqual({ ok: false, reason: 'invalid_input' });
      }
    });

    it('person: a presentation without any disclosure still has the required claims check', async () => {
      const token = await craft(registry, base(PERSON_VCT, registry.did, owner.did));
      expect(await verifyPerson(token)).toMatchObject({ ok: true });
    });

    it('binding: each missing required claim is invalid_input', async () => {
      const full = { ...base(BINDING_VCT, owner.did, agent.did), cnf: { jwk: agent.pub } };
      for (const claim of ['iss', 'sub', 'jti', 'iat', 'exp', 'cnf', 'vct'] as const) {
        const { [claim]: _omit, ...rest } = full;
        const token = await craft(owner, rest);
        expect(await verifyB(token), `missing ${claim}`).toEqual({ ok: false, reason: 'invalid_input' });
      }
    });

    it('mandate: each missing required claim is invalid_input', async () => {
      const full = {
        ...base(MANDATE_VCT, owner.did, agent.did),
        cnf: { jwk: agent.pub },
        limits: LIMITS,
      };
      for (const claim of ['iss', 'sub', 'jti', 'iat', 'exp', 'cnf', 'limits', 'vct'] as const) {
        const { [claim]: _omit, ...rest } = full;
        const token = await craft(owner, rest);
        expect(await verifyM(token), `missing ${claim}`).toEqual({ ok: false, reason: 'invalid_input' });
      }
    });

    it('mandate: a limit field missing from limits is invalid_input', async () => {
      const { maxDurationMinutes: _m, ...partial } = LIMITS;
      const token = await craft(owner, {
        ...base(MANDATE_VCT, owner.did, agent.did),
        cnf: { jwk: agent.pub },
        limits: partial,
      });
      expect(await verifyM(token)).toEqual({ ok: false, reason: 'invalid_input' });
    });

    it('rejects a credential of the wrong type', async () => {
      expect(await verifyB(mandate.credential)).toEqual({ ok: false, reason: 'invalid_input' });
      expect(await verifyM(binding.credential)).toEqual({ ok: false, reason: 'invalid_input' });
    });
  });

  describe('throwing Clock fails closed (11.4, 11.5)', () => {
    it('returns verification_error and never throws', async () => {
      await expect(verifyPerson(person.credential, {}, throwingClock)).resolves.toEqual(VERIFICATION_ERROR);
      await expect(verifyB(binding.credential, {}, throwingClock)).resolves.toEqual(VERIFICATION_ERROR);
      await expect(verifyM(mandate.credential, {}, throwingClock)).resolves.toEqual(VERIFICATION_ERROR);
    });

    it('a non-instant clock reading is rejected as invalid_input', async () => {
      const invalid = { ok: false, reason: 'invalid_input' };
      expect(await verifyPerson(person.credential, {}, nonNumberClock)).toEqual(invalid);
      expect(await verifyB(binding.credential, {}, nonNumberClock)).toEqual(invalid);
      expect(await verifyM(mandate.credential, {}, nonNumberClock)).toEqual(invalid);
    });

    it('a missing Clock is invalid_input', async () => {
      const invalid = { ok: false, reason: 'invalid_input' };
      expect(await verifyB(binding.credential, {}, {} as never)).toEqual(invalid);
    });
  });

  describe('throwing revocation source fails closed (10.9, 11.4)', () => {
    it('returns a failure result and never throws', async () => {
      for (const out of [
        await verifyPerson(person.credential, { revocations: throwingRevocations }),
        await verifyB(binding.credential, { revocations: throwingRevocations }),
        await verifyM(mandate.credential, { revocations: throwingRevocations }),
      ]) {
        expect(out.ok).toBe(false);
        expect(out).toEqual(expect.objectContaining({ reason: expect.stringMatching(/^(invalid_input|verification_error|revocation_unavailable)$/) }));
      }
    });
  });

  describe('revocation_unavailable (3.14, 4.10, 5.11, 10.9)', () => {
    it('an undefined or malformed list is revocation_unavailable', async () => {
      const unavailable = { ok: false, reason: 'revocation_unavailable' };
      for (const revocations of [undefined, { ids: 'x' }, { ids: [1, 2] }, {}]) {
        expect(await verifyPerson(person.credential, { revocations })).toEqual(unavailable);
        expect(await verifyB(binding.credential, { revocations })).toEqual(unavailable);
        expect(await verifyM(mandate.credential, { revocations })).toEqual(unavailable);
      }
    });

    it('a readable list that holds the id is revoked, one that does not is accepted', async () => {
      expect(await verifyPerson(person.credential, { revocations: revokedWith(person.id) })).toEqual({
        ok: false,
        reason: 'revoked',
      });
      expect(await verifyB(binding.credential, { revocations: revokedWith(binding.id) })).toEqual({
        ok: false,
        reason: 'revoked',
      });
      expect(await verifyM(mandate.credential, { revocations: revokedWith(mandate.id) })).toEqual({
        ok: false,
        reason: 'revoked',
      });
      expect(await verifyB(binding.credential, { revocations: revokedWith(mandate.id) })).toMatchObject({ ok: true });
    });

    it('expiry takes precedence over an unavailable revocation list', async () => {
      const expired = { ok: false, reason: 'expired' };
      expect(await verifyPerson(person.credential, { revocations: undefined }, at(EXP))).toEqual(expired);
      expect(await verifyB(binding.credential, { revocations: undefined }, at(EXP))).toEqual(expired);
      expect(await verifyM(mandate.credential, { revocations: undefined }, at(EXP))).toEqual(expired);
    });
  });

  describe('exact-expiry boundaries (3.11, 4.9, 5.10)', () => {
    it('is valid one second before exp and expired exactly at exp', async () => {
      expect(await verifyPerson(person.credential, {}, at(EXP - 1000))).toMatchObject({ ok: true });
      expect(await verifyPerson(person.credential, {}, at(EXP))).toEqual({ ok: false, reason: 'expired' });
      expect(await verifyPerson(person.credential, {}, at(EXP + 1000))).toEqual({ ok: false, reason: 'expired' });

      expect(await verifyB(binding.credential, {}, at(EXP - 1000))).toMatchObject({ ok: true });
      expect(await verifyB(binding.credential, {}, at(EXP))).toEqual({ ok: false, reason: 'expired' });
      expect(await verifyB(binding.credential, {}, at(EXP + 1000))).toEqual({ ok: false, reason: 'expired' });

      expect(await verifyM(mandate.credential, {}, at(EXP - 1000))).toMatchObject({ ok: true });
      expect(await verifyM(mandate.credential, {}, at(EXP))).toEqual({ ok: false, reason: 'expired' });
      expect(await verifyM(mandate.credential, {}, at(EXP + 1000))).toEqual({ ok: false, reason: 'expired' });
    });

    it('mandate is expired exactly at limits.notAfter even when exp is later', async () => {
      const notAfter = NOW + 1_800_000;
      const issued = await issueMandate(
        {
          ownerKey: owner.priv,
          agentDid: agent.did,
          limits: { ...LIMITS, notAfter },
          expiresAt: notAfter,
        },
        issueCtx,
      );
      if (!issued.ok) throw new Error('issue');
      expect(await verifyM(issued.value.credential, {}, at(notAfter - 1000))).toMatchObject({ ok: true });
      expect(await verifyM(issued.value.credential, {}, at(notAfter))).toEqual({ ok: false, reason: 'expired' });

      // exp later than notAfter, crafted directly: notAfter alone must expire the mandate.
      const token = await craft(owner, {
        vct: MANDATE_VCT,
        iss: owner.did,
        sub: agent.did,
        jti: 'id-2',
        iat: Math.floor(NOW / 1000),
        exp: Math.floor(EXP / 1000),
        cnf: { jwk: agent.pub },
        limits: { ...LIMITS, notAfter },
      });
      expect(await verifyM(token, {}, at(notAfter - 1000))).toMatchObject({ ok: true });
      expect(await verifyM(token, {}, at(notAfter))).toEqual({ ok: false, reason: 'expired' });
    });

    it('binding issued with the 90-day cap verifies one second before and fails at expiry', async () => {
      const cap = NOW + 7_776_000_000;
      const issued = await issueBinding({ ownerKey: owner.priv, agentDid: agent.did, expiresAt: cap }, issueCtx);
      if (!issued.ok) throw new Error('issue');
      expect(await verifyB(issued.value.credential, {}, at(cap - 1000))).toMatchObject({ ok: true });
      expect(await verifyB(issued.value.credential, {}, at(cap))).toEqual({ ok: false, reason: 'expired' });
    });
  });
});
