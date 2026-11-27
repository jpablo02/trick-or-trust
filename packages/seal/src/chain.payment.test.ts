import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { issueBinding } from './binding.js';
import { verifyChain, type VerifyChainArgs } from './chain.js';
import { jwkToDid } from './did.js';
import { issueMandate } from './mandate.js';
import { createPersonPresentation, issuePersonCredential } from './person.js';
import { createPresentation } from './presentation.js';
import { emptyRevocationList, revoke } from './revocation.js';
import { FakeClock, SpyNonceStore } from './testing/doubles.js';
import { PAYMENT_ASSET, PAYMENT_NETWORK } from './types.js';
import type { PaymentMandateLimits, PaymentRequest, PrivateJwk, PublicJwk } from './types.js';

// verifyChain with a payment mandate and a payment request.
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
function must<T>(r: { ok: true; value: T } | { ok: false; reason: string }): T {
  if (!r.ok) throw new Error(r.reason);
  return r.value;
}

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const SHOP = 'https://shop.example';
const NONCE = 'pay-chain-nonce';
const PAYER = '0x2222222222222222222222222222222222222222';
const LIMITS: PaymentMandateLimits = {
  action: 'x402.pay',
  counterparty: SHOP,
  maxAmountPerPayment: 50_000,
  maxAmountPerDay: 200_000,
  payerAddress: PAYER,
  notBefore: NOW,
  notAfter: NOW + 24 * HOUR,
};
const REQUEST: PaymentRequest = {
  action: 'x402.pay',
  counterparty: SHOP,
  start: NOW + HOUR,
  payment: { network: PAYMENT_NETWORK, asset: PAYMENT_ASSET, amount: 50_000, payer: PAYER },
};

describe('verifyChain with a payment mandate', () => {
  let args: VerifyChainArgs;
  let mandateId: string;
  const clock = new FakeClock(NOW);
  const ctxOf = (store = new SpyNonceStore()) => ({ clock: clock.clock, nonceStore: store });

  beforeAll(async () => {
    const registry = await newKey();
    const owner = await newKey();
    const agent = await newKey();
    const ic = { clock: () => NOW };
    const person = must(
      await issuePersonCredential(
        { registryKey: registry.priv, ownerDid: owner.did, claims: { name: 'Ada' }, expiresAt: NOW + 48 * HOUR },
        ic,
      ),
    );
    const personPresentation = must(await createPersonPresentation({ credential: person.credential })).presentation;
    const binding = must(await issueBinding({ ownerKey: owner.priv, agentDid: agent.did, expiresAt: NOW + 48 * HOUR }, ic));
    const mandate = must(
      await issueMandate({ ownerKey: owner.priv, agentDid: agent.did, limits: LIMITS, expiresAt: NOW + 12 * HOUR }, ic),
    );
    mandateId = mandate.id;
    const agentPresentation = must(
      await createPresentation(
        { holderKey: agent.priv, credential: mandate.credential, claims: [], nonce: NONCE, audience: SHOP },
        ic,
      ),
    ).presentation;
    args = {
      personPresentation,
      binding: binding.credential,
      agentPresentation,
      registryKey: registry.pub,
      registryIssuer: registry.did,
      action: REQUEST,
      revocations: emptyRevocationList(),
      expectedAudience: SHOP,
      expectedNonce: NONCE,
    };
  });

  it('accepts a valid payment and returns the payment limits', async () => {
    const store = new SpyNonceStore();
    const out = await verifyChain(args, ctxOf(store));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.limits).toEqual(LIMITS);
    expect(out.value.ownerClaims).toEqual({ name: 'Ada' });
    expect(store.consumed).toEqual([NONCE]);
  });

  it('rejects an amount over the limit without consuming the nonce', async () => {
    const store = new SpyNonceStore();
    const action = { ...REQUEST, payment: { ...REQUEST.payment, amount: 50_001 } };
    expect(await verifyChain({ ...args, action }, ctxOf(store))).toEqual({ ok: false, reason: 'amount_exceeded' });
    expect(store.untouched).toBe(true);
  });

  it('rejects another network, asset or payer', async () => {
    const cases: Array<[Partial<PaymentRequest['payment']>, string]> = [
      [{ network: 'eip155:8453' }, 'network_not_allowed'],
      [{ asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' }, 'asset_not_allowed'],
      [{ payer: '0x3333333333333333333333333333333333333333' }, 'payer_not_allowed'],
    ];
    for (const [change, reason] of cases) {
      const store = new SpyNonceStore();
      const action = { ...REQUEST, payment: { ...REQUEST.payment, ...change } };
      expect(await verifyChain({ ...args, action }, ctxOf(store))).toEqual({ ok: false, reason });
      expect(store.untouched).toBe(true);
    }
  });

  it('rejects a wrong counterparty', async () => {
    for (const counterparty of ['https://other.example', `${SHOP}/`, 'https://Shop.example']) {
      const store = new SpyNonceStore();
      const out = await verifyChain({ ...args, action: { ...REQUEST, counterparty } }, ctxOf(store));
      expect(out).toEqual({ ok: false, reason: 'counterparty_not_allowed' });
      expect(store.untouched).toBe(true);
    }
  });

  it('rejects a payment before notBefore and at notAfter', async () => {
    for (const start of [NOW - 1, LIMITS.notAfter]) {
      const out = await verifyChain({ ...args, action: { ...REQUEST, start } }, ctxOf());
      expect(out).toEqual({ ok: false, reason: 'outside_date_range' });
    }
  });

  it('rejects an action request (not a payment) against a payment mandate', async () => {
    const action = { action: 'x402.book', counterparty: SHOP, start: NOW + HOUR, durationMinutes: 5 };
    expect(await verifyChain({ ...args, action }, ctxOf())).toEqual({ ok: false, reason: 'action_not_allowed' });
  });

  it('fails with revoked when the payment mandate is revoked', async () => {
    const revocations = must(revoke(emptyRevocationList(), mandateId));
    expect(await verifyChain({ ...args, revocations }, ctxOf())).toEqual({ ok: false, reason: 'revoked' });
  });

  it('fails with expired once the mandate has expired', async () => {
    const late = new FakeClock(NOW + 13 * HOUR);
    const out = await verifyChain(args, { clock: late.clock, nonceStore: new SpyNonceStore() });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.reason).toBe('expired');
  });});
