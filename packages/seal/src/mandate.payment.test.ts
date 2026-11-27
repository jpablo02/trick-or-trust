import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { jwkToDid } from './did.js';
import { issueMandate, verifyMandate } from './mandate.js';
import { emptyRevocationList, revoke } from './revocation.js';
import { issueCredential } from './sdjwt.js';
import { MANDATE_VCT } from './mandate.js';
import { arbKeyPair, initKeyPool, keyPool } from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';
import { MAX_PAYMENT_UNITS } from './types.js';
import type { PublicJwk } from './types.js';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const PAYER = '0xAbCdEf0123456789abcdef0123456789ABCDEF01';
const PAY = {
  action: 'x402.pay',
  counterparty: 'https://shop.example',
  maxAmountPerPayment: 50_000,
  maxAmountPerDay: 200_000,
  payerAddress: PAYER,
  notBefore: NOW,
  notAfter: NOW + 24 * HOUR,
};
const ACTION = { action: 'book', counterparty: 'clinic', maxDurationMinutes: 60, notBefore: NOW, notAfter: NOW + 24 * HOUR };
const PAY_FIELDS = { maxAmountPerPayment: 1, maxAmountPerDay: 2, payerAddress: PAYER };

const did = (jwk: PublicJwk): string => {
  const d = jwkToDid(jwk);
  if (!d.ok) throw new Error('did');
  return d.value;
};

beforeAll(async () => {
  await initKeyPool();
}, 60_000);

const issue = (limits: unknown, expiresAt = NOW + 12 * HOUR) => {
  const [owner, agent] = keyPool();
  return issueMandate(
    { ownerKey: owner!.privateJwk, agentDid: did(agent!.publicJwk), limits: limits as never, expiresAt },
    { clock: () => NOW },
  );
};
const verify = (credential: string, at = NOW, revocations = emptyRevocationList()) =>
  verifyMandate({ credential, revocations }, { clock: () => at });

describe('payment mandates', () => {
  it('issues and verifies, returning the same payment limits', async () => {
    const issued = await issue(PAY);
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    const out = await verify(issued.value.credential);
    expect(out.ok && out.value.limits).toEqual(PAY);
  });

  it('does not sign unknown fields', async () => {
    const issued = await issue({ ...PAY, secret: 'x', note: 1 });
    if (!issued.ok) throw new Error('issue');
    const out = await verify(issued.value.credential);
    expect(out.ok && out.value.limits).toEqual(PAY);
    const payload = JSON.parse(atob(issued.value.credential.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')));
    expect(Object.keys(payload.limits).sort()).toEqual(Object.keys(PAY).sort());
  });

  it('rejects invalid payment limits on issue with invalid_limits', async () => {
    const bad = { ok: false, reason: 'invalid_limits' };
    for (const limits of [
      { ...PAY, maxDurationMinutes: 60 },
      { ...PAY, counterparty: 'https://shop.example/path' },
      { ...PAY, counterparty: 'https://Shop.example' },
      { ...PAY, maxAmountPerPayment: 0 },
      { ...PAY, maxAmountPerDay: 49_999 },
      { ...PAY, maxAmountPerDay: MAX_PAYMENT_UNITS + 1 },
      { ...PAY, payerAddress: '0x12' },
      { ...PAY, notAfter: PAY.notBefore },
      { ...ACTION, maxAmountPerPayment: 1 },
      { ...ACTION, payerAddress: PAYER },
      { ...ACTION, action: 'x402.pay' },
    ]) {
      expect(await issue(limits)).toEqual(bad);
    }
  });

  it('keeps the expiry rules for payment mandates', async () => {
    const bad = { ok: false, reason: 'invalid_limits' };
    expect(await issue(PAY, NOW)).toEqual(bad);
    expect(await issue(PAY, PAY.notAfter + 1)).toEqual(bad);
    expect((await issue(PAY, PAY.notAfter)).ok).toBe(true);
  });

  it('rejects expired and revoked payment mandates on verify', async () => {
    const issued = await issue(PAY);
    if (!issued.ok) throw new Error('issue');
    expect(await verify(issued.value.credential, NOW + 12 * HOUR)).toEqual({ ok: false, reason: 'expired' });
    const list = revoke(emptyRevocationList(), issued.value.id);
    if (!list.ok) throw new Error('revoke');
    expect(await verify(issued.value.credential, NOW, list.value)).toEqual({ ok: false, reason: 'revoked' });
    expect(
      await verifyMandate({ credential: issued.value.credential, revocations: undefined }, { clock: () => NOW }),
    ).toEqual({
      ok: false,
      reason: 'revocation_unavailable',
    });
  });

  it('rejects a signed mandate whose limits break the shape rules with invalid_input', async () => {
    // Credentials signed directly (bypassing issueMandate) with limits that issueMandate would refuse.
    const [owner, agent] = keyPool();
    const signed = async (limits: unknown): Promise<string> => {
      const out = await issueCredential({
        issuerKey: owner!.privateJwk,
        vct: MANDATE_VCT,
        iss: did(owner!.publicJwk),
        sub: did(agent!.publicJwk),
        issuedAt: NOW,
        expiresAt: NOW + 12 * HOUR,
        cnf: agent!.publicJwk,
        claims: { limits },
      });
      return out.credential;
    };
    for (const limits of [
      { ...PAY, maxDurationMinutes: 60 },
      { ...PAY, counterparty: 'https://shop.example/x' },
      { ...PAY, payerAddress: 'nope' },
      { ...PAY, maxAmountPerPayment: 0 },
      { ...ACTION, payerAddress: PAYER },
      { ...ACTION, maxAmountPerDay: 5 },
      { action: 'x402.pay', counterparty: 'https://shop.example', maxDurationMinutes: 60, notBefore: NOW, notAfter: NOW + HOUR },
    ]) {
      expect(await verify(await signed(limits))).toEqual({ ok: false, reason: 'invalid_input' });
    }
  });
});

describe('Feature: agent-payments, Property 8 (mandates): round trip', () => {
  const arbAddress = fc.stringMatching(/^[0-9a-fA-F]{40}$/).map((h) => `0x${h}`);
  const arbPayment = fc
    .record({
      host: fc.stringMatching(/^[a-z][a-z0-9]{0,10}(\.[a-z]{2,5})?$/),
      scheme: fc.constantFrom('http', 'https'),
      perPayment: fc.integer({ min: 1, max: MAX_PAYMENT_UNITS }),
      extraDay: fc.integer({ min: 0, max: MAX_PAYMENT_UNITS }),
      payerAddress: arbAddress,
      notBefore: fc.integer({ min: 1_600_000_000_000, max: 2_000_000_000_000 }),
      windowMs: fc.integer({ min: 10_000, max: 30 * 86_400_000 }),
    })
    .map((r) => ({
      action: 'x402.pay' as const,
      counterparty: `${r.scheme}://${r.host}`,
      maxAmountPerPayment: r.perPayment,
      maxAmountPerDay: Math.min(MAX_PAYMENT_UNITS, r.perPayment + r.extraDay),
      payerAddress: r.payerAddress,
      notBefore: r.notBefore,
      notAfter: r.notBefore + r.windowMs,
    }));

  it('issue then verify returns the same payment limits', async () => {
    await fc.assert(
      fc.asyncProperty(arbKeyPair, arbKeyPair, arbPayment, async (owner, agent, limits) => {
        const issued = await issueMandate(
          { ownerKey: owner.privateJwk, agentDid: did(agent.publicJwk), limits, expiresAt: limits.notBefore + 5000 },
          { clock: () => limits.notBefore },
        );
        expect(issued.ok).toBe(true);
        if (!issued.ok) return;
        const out = await verifyMandate(
          { credential: issued.value.credential, revocations: emptyRevocationList() },
          { clock: () => limits.notBefore },
        );
        expect(out.ok && out.value.limits).toEqual(limits);
      }),
      { numRuns: RUNS },
    );
  }, 60_000);
});

describe('Feature: agent-payments, Property 9: shape exclusivity', () => {
  const arbPaymentField = fc.constantFrom(...Object.keys(PAY_FIELDS));
  const arbAnyValue = fc.oneof(fc.constant(undefined), fc.constant(null), fc.integer(), fc.string(), fc.boolean());

  it('a payment mandate with maxDurationMinutes is rejected on issue and on verify', async () => {
    const [owner, agent] = keyPool();
    await fc.assert(
      fc.asyncProperty(arbAnyValue, async (value) => {
        const limits = { ...PAY, maxDurationMinutes: value };
        expect(await issue(limits)).toEqual({ ok: false, reason: 'invalid_limits' });
        const credential = (
          await issueCredential({
            issuerKey: owner!.privateJwk,
            vct: MANDATE_VCT,
            iss: did(owner!.publicJwk),
            sub: did(agent!.publicJwk),
            issuedAt: NOW,
            expiresAt: NOW + HOUR,
            cnf: agent!.publicJwk,
            claims: { limits: value === undefined ? { ...PAY, maxDurationMinutes: 60 } : limits },
          })
        ).credential;
        expect(await verify(credential)).toEqual({ ok: false, reason: 'invalid_input' });
      }),
      { numRuns: RUNS },
    );
  }, 60_000);

  it('a non-payment mandate with any payment field is rejected on issue and on verify', async () => {
    const [owner, agent] = keyPool();
    await fc.assert(
      fc.asyncProperty(arbPaymentField, arbAnyValue, async (field, value) => {
        const limits = { ...ACTION, [field]: value === undefined ? PAY_FIELDS[field as keyof typeof PAY_FIELDS] : value };
        expect(await issue(limits)).toEqual({ ok: false, reason: 'invalid_limits' });
        const credential = (
          await issueCredential({
            issuerKey: owner!.privateJwk,
            vct: MANDATE_VCT,
            iss: did(owner!.publicJwk),
            sub: did(agent!.publicJwk),
            issuedAt: NOW,
            expiresAt: NOW + HOUR,
            cnf: agent!.publicJwk,
            claims: { limits },
          })
        ).credential;
        expect(await verify(credential)).toEqual({ ok: false, reason: 'invalid_input' });
      }),
      { numRuns: RUNS },
    );
  }, 60_000);
});

describe('Feature: agent-payments, Property 6: expiry and revocation of payment mandates', () => {
  it('a payment mandate is rejected at or after its expiry and when revoked, accepted before', async () => {
    const issued = await issue(PAY);
    if (!issued.ok) throw new Error('issue');
    const revoked = revoke(emptyRevocationList(), issued.value.id);
    if (!revoked.ok) throw new Error('revoke');
    const expiresAt = NOW + 12 * HOUR;
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: NOW, max: PAY.notAfter + 2 * HOUR }), fc.boolean(), async (at, isRevoked) => {
        const out = await verify(issued.value.credential, at, isRevoked ? revoked.value : emptyRevocationList());
        // exp is in whole seconds: stay clear of the one-second rounding around the expiry instant.
        if (Math.abs(at - expiresAt) < 1000) return;
        if (at > expiresAt) expect(out).toEqual({ ok: false, reason: 'expired' });
        else if (isRevoked) expect(out).toEqual({ ok: false, reason: 'revoked' });
        else expect(out.ok).toBe(true);
      }),
      { numRuns: RUNS },
    );
  }, 60_000);
});