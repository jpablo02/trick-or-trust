// Property 20 for the payment flow: with the REAL lazy signer and a key generated at run time, no tool result, error,
// log line, ledger, notice or store file other than the key file holds the key in any common encoding.
import fc from 'fast-check';
import { decodePaymentSignatureHeader } from '@x402/core/http';
import { generatePrivateKey } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { addressOf, PAY_KEY_FILE, payKeyV1, printPayKeyFile } from './pay-key.js';
import { createLazySigner } from './signer.js';
import { containsSecret } from './testing/secret-scan.js';
import { createWorld, goodAccept, STORE, type WorldOptions } from './testing/world.js';

async function worldWithKey(key: `0x${string}`, options: WorldOptions = {}) {
  const payer = addressOf(key);
  return createWorld({
    mandates: [{ payerAddress: payer }],
    ...options,
    signerAddress: payer,
    signer: async (fs) => {
      fs.seed(`${STORE}/${PAY_KEY_FILE}`, printPayKeyFile(payKeyV1(key)));
      const lazy = await createLazySigner({ fs, storeDir: STORE });
      if (!lazy.ok) throw new Error('signer');
      return lazy.signer;
    },
  });
}

function everything(world: Awaited<ReturnType<typeof worldWithKey>>, results: unknown[]): string {
  const files = [...world.fs.files.entries()].filter(([path]) => !path.endsWith(PAY_KEY_FILE)).map(([, file]) => file.data);
  return [JSON.stringify(results), ...files, ...world.telegram, ...world.relayRequests, ...world.seller.requests.map((r) => r.url)].join('\n');
}

describe('Feature: agent-payments, Property 20 (payment flow): no secret in any output', () => {
  it('a real signed payment leaves no trace of the key', async () => {
    const key = generatePrivateKey();
    const world = await worldWithKey(key);
    const out = await world.tool.pay('https://shop.example/paid');
    await world.tool.settled();
    expect(out).toMatchObject({ ok: true, paid: true });
    expect(containsSecret(everything(world, [out]), key)).toBe(false);
    expect(containsSecret(world.fs.text(`${STORE}/${PAY_KEY_FILE}`) ?? '', key)).toBe(true); // the scan does find it where it is
  });

  it('the authorization the seller receives is for the checked requirement, signed by the Payer_Address', async () => {
    const key = generatePrivateKey();
    const payTo = '0x3333333333333333333333333333333333333333';
    const world = await worldWithKey(key, { seller: { accepts: [goodAccept({ amount: '12345', payTo })] } });
    expect((await world.tool.pay('https://shop.example/paid')).ok).toBe(true);
    expect(world.seller.paymentHeaders).toHaveLength(1);
    const payload = decodePaymentSignatureHeader(world.seller.paymentHeaders[0] as string) as unknown as { accepted: Record<string, unknown>; payload: { authorization: Record<string, string> } };
    expect(payload.accepted).toMatchObject({ scheme: 'exact', network: 'eip155:84532', amount: '12345', payTo });
    expect(payload.payload.authorization).toMatchObject({ from: addressOf(key), to: payTo, value: '12345' });
  });

  it('errors never hold the key, whatever fails', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('denied_amount', 'wrong_payer', 'key_file_broken', 'ledger_broken', 'decline'), async (failure) => {
        const key = generatePrivateKey();
        const world = await worldWithKey(key, {
          mandates: failure === 'decline' ? [] : [{ payerAddress: failure === 'wrong_payer' ? '0x4444444444444444444444444444444444444444' : addressOf(key) }],
          answer: 'decline',
          seller: failure === 'denied_amount' ? { accepts: [goodAccept({ amount: '0.5' })] } : {},
        });
        if (failure === 'key_file_broken') world.fs.seed(`${STORE}/${PAY_KEY_FILE}`, `{"v":1,"address":"${addressOf(key)}","privateKey":"0x00"}`);
        if (failure === 'ledger_broken') world.fs.seed(`${STORE}/payment-spend.json`, '{broken');
        const out = await world.tool.pay('https://shop.example/paid');
        await world.tool.settled();
        expect(out.ok).toBe(false);
        expect(containsSecret(everything(world, [out]), key)).toBe(false);
      }),
      { numRuns: 100 },
    );
  });
});
