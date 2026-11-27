// Whatever a seller lists in its 402, the tool signs at most one authorization, only for a requirement on Base Sepolia
// test USDC that the mandate allows, and exactly the one that was checked (Requirements 9.1 to 9.3, Property 13 at the
// integration level). A hostile or malformed list ends in a denial, never a signature.
import fc from 'fast-check';
import { PAYMENT_ASSET, PAYMENT_NETWORK } from '@trick-or-trust/seal';
import { decodePaymentSignatureHeader } from '@x402/core/http';
import { describe, expect, it } from 'vitest';
import { PAY_TO } from './testing/arbitraries.js';
import { createWorld, goodAccept, OTHER_ASSET, OTHER_NETWORK } from './testing/world.js';

const networkArb = fc.constantFrom(PAYMENT_NETWORK, PAYMENT_NETWORK, OTHER_NETWORK, 'eip155:1', 'solana:mainnet', 'eip155:84532 ', 'EIP155:84532');
const assetArb = fc.constantFrom(PAYMENT_ASSET, PAYMENT_ASSET.toLowerCase(), PAYMENT_ASSET.toUpperCase().replace('0X', '0x'), OTHER_ASSET, '0x', 'USDC');
const amountArb = fc.oneof(
  fc.constantFrom('1', '10000', '50000', '50001', '200000', '999999999', '1000000000', '1000000001', '0', '-1', '1.5', '1e3', '0x10', ' 5', '', '00005'),
  fc.integer({ min: 1, max: 300_000 }).map(String),
);
const payToArb = fc.constantFrom(PAY_TO, '0x3333333333333333333333333333333333333333', '0x123', 'shop', PAY_TO.toUpperCase().replace('0X', '0x'));
const schemeArb = fc.constantFrom('exact', 'exact', 'upto', 'EXACT');
const acceptArb = fc
  .record({ scheme: schemeArb, network: networkArb, asset: assetArb, amount: amountArb, payTo: payToArb })
  .map((r) => goodAccept(r));

describe('Feature: agent-payments, Property 13 (integration): the tool signs only what the allow-list and the mandate allow', () => {
  it('for any list of requirements at most one authorization is signed, and it is a checked one', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(acceptArb, { minLength: 1, maxLength: 4 }), async (accepts) => {
        const world = await createWorld({
          mandates: [{ maxAmountPerPayment: 50_000, maxAmountPerDay: 200_000 }],
          answer: 'decline',
          seller: { accepts },
        });
        const out = await world.tool.pay('https://shop.example/paid');
        await world.tool.settled();
        expect(world.signer.calls).toBeLessThanOrEqual(1);
        expect(world.seller.paymentHeaders.length).toBe(world.signer.calls);
        const total = (await world.ledger()).reduce((sum, e) => sum + e.amount, 0);
        expect(total).toBeLessThanOrEqual(200_000);
        if (world.signer.calls === 0) {
          expect(out.ok).toBe(false);
          return;
        }
        const header = decodePaymentSignatureHeader(world.seller.paymentHeaders[0] as string) as unknown as { accepted: Record<string, string> };
        const a = header.accepted;
        expect(a['scheme']).toBe('exact');
        expect(a['network']).toBe(PAYMENT_NETWORK);
        expect((a['asset'] ?? '').toLowerCase()).toBe(PAYMENT_ASSET.toLowerCase());
        expect(a['amount']).toMatch(/^[1-9][0-9]{0,9}$/);
        expect(Number(a['amount'])).toBeLessThanOrEqual(50_000);
        expect(a['payTo']).toMatch(/^0x[0-9a-fA-F]{40}$/);
        // The amount that was recorded is the amount that was signed.
        expect(total).toBe(Number(a['amount']));
        // Mandate allowed it, so the Owner was never asked.
        expect(world.relayRequests).toEqual([]);
      }),
      { numRuns: 100 },
    );
  });
});
