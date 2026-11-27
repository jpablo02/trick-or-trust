import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifyChainParts } from './chain.js';
import { authorize } from './limits.js';
import { GATEKEEPER_PURPOSE_PREFIX, parseGatekeeperPurpose } from './purpose-v2.js';
import { acceptRevocationList, verifyRevocationList } from './revocation-signed.js';
import {
  canonicalOrigin,
  checkDailyLimit,
  formatUsdc,
  parseUsdc,
  spentInWindow,
  validateMandateLimits,
} from './payment.js';
import { PAYMENT_ASSET, PAYMENT_NETWORK } from './types.js';

// The payment helpers and the payment path of authorize need no Buffer and no Node-only API.
const LIMITS = {
  action: 'x402.pay',
  counterparty: 'https://shop.example',
  maxAmountPerPayment: 50_000,
  maxAmountPerDay: 200_000,
  payerAddress: '0x1111111111111111111111111111111111111111',
  notBefore: 1_800_000_000_000,
  notAfter: 1_800_086_400_000,
};

describe('payment helpers without Buffer', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('work with Buffer removed', () => {
    vi.stubGlobal('Buffer', undefined);
    expect(canonicalOrigin('https://Shop.Example:443/x')).toEqual({ ok: true, value: 'https://shop.example' });
    expect(parseUsdc('0.05')).toBe(50_000);
    expect(formatUsdc(50_000)).toBe('0.05');
    expect(checkDailyLimit({ spent: 1, amount: 1, maxAmountPerDay: 2 }).ok).toBe(true);
    expect(spentInWindow([], 0, 'm')).toEqual({ ok: true, value: 0 });
    expect(validateMandateLimits(LIMITS).ok).toBe(true);
    const request = {
      action: 'x402.pay',
      counterparty: LIMITS.counterparty,
      start: LIMITS.notBefore,
      payment: { network: PAYMENT_NETWORK, asset: PAYMENT_ASSET, amount: 1, payer: LIMITS.payerAddress },
    };
    expect(authorize(request, LIMITS).ok).toBe(true);
  });

  it('gatekeeper purpose and signed revocation list work with Buffer removed', async () => {
    vi.stubGlobal('Buffer', undefined);
    expect(parseGatekeeperPurpose('not a purpose')).toBeUndefined();
    expect(GATEKEEPER_PURPOSE_PREFIX).toBe('ttt-pay/2');
    const r = await verifyRevocationList({
      jws: 'a.b.c',
      expectedOwner: 'did:jwk:x',
    } as Parameters<typeof verifyRevocationList>[0]);
    expect(r.ok).toBe(false);
    expect(acceptRevocationList).toBeTypeOf('function');
    expect(verifyChainParts).toBeTypeOf('function');
  });
});
