import { jwkToDid, PAYMENT_ACTION } from '@trick-or-trust/seal';
import type { Did, PublicJwk } from '@trick-or-trust/seal';
import { vi } from 'vitest';
import type { Confirmations, PaymentMandateForm } from '../flows/mandate.js';
import { generateProtectedKey, ownerDidFromJwk } from '../key-protection.js';
import { MemoryKeyStore } from '../store/memory-store.js';
import type { PasskeyRecord } from '../store/types.js';
import type { UnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import type { Grant } from '../unlock/grant-ledger.js';
/** Shared fixtures for the payment mandate tests. Test keys only; nothing here is printed. */
export const PAY_NOW = 1_700_000_000_000;
export const PAY_RELAY = 'https://relay.example';
export const PAY_OFFER_ID = 'A'.repeat(43);
export const PAY_PAYER = `0x${'ab'.repeat(20)}`;
export const PAY_SHOP = 'https://shop.example';
export const DAY_MS = 86_400_000;
export async function newAgentDid(): Promise<Did> {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as PublicJwk);
  if (!r.ok) throw new Error('did');
  return r.value;
}
export const validPaymentForm = (over: Partial<PaymentMandateForm> = {}): PaymentMandateForm => ({
  action: PAYMENT_ACTION,
  counterparty: PAY_SHOP,
  maxAmountPerPayment: 50_000,
  maxAmountPerDay: 200_000,
  payerAddress: PAY_PAYER,
  notBefore: PAY_NOW,
  notAfter: PAY_NOW + 7 * DAY_MS,
  ...over,
});
export const PAYMENT_FIELD_NAMES = [
  'action',
  'counterparty',
  'maxAmountPerPayment',
  'maxAmountPerDay',
  'payerAddress',
  'notBefore',
  'notAfter',
] as const;
/** Every confirmation true, including the action-only `maxDurationMinutes`, which a payment ignores. */
export const allPaymentConfirmed = (): Confirmations => ({
  action: true,
  counterparty: true,
  maxDurationMinutes: false,
  notBefore: true,
  notAfter: true,
  maxAmountPerPayment: true,
  maxAmountPerDay: true,
  payerAddress: true,
});
/** A Wallet with an Owner key (policy mode) and a gate double that mints a real grant in the ledger. */
export async function paymentRig(opts: { unlock?: boolean } = {}) {
  const allow = opts.unlock !== false;
  const store = new MemoryKeyStore();
  const key = await generateProtectedKey('policy');
  const did = ownerDidFromJwk(key.publicJwk);
  const passkey: PasskeyRecord = { credentialId: new Uint8Array([1]), rpId: 'wallet.test', mode: 'policy', prfSupported: false };
  await store.createOwnerIfAbsent(
    { mode: 'policy', privateKey: key.privateKey, publicJwk: key.publicJwk, did, createdAt: PAY_NOW },
    passkey,
  );
  const ledger = new GrantLedger();
  const grants: Grant[] = [];
  const request = vi.fn(async (steps: Parameters<UnlockGate['request']>[0]) => {
    if (!allow) return { ok: false, reason: 'cancelled' } as const;
    const grant = ledger.mint(steps, PAY_NOW);
    grants.push(grant);
    return { ok: true, grant } as const;
  });
  const gate: UnlockGate = { mode: async () => 'policy', request };
  return { store, ledger, gate, request, grants, did, clock: () => PAY_NOW };
}
/** Every readable part of an SD-JWT or JWT string, decoded, so a test can search for a field name. */
export function decodedParts(credential: string): string[] {
  const out: string[] = [];
  for (const part of credential.split(/[~.]/)) {
    try {
      out.push(Buffer.from(part, 'base64url').toString('utf8'));
    } catch {
      /* not base64url */
    }
  }
  return out;
}
