// Integration tests of the payment flow with the REAL `x402Client`, `ExactEvmScheme`, Guard `askOwner` and Seal. The
// signer is a recorder: `signer.calls` says whether anything was signed.
import { describe, expect, it } from 'vitest';
import { payErrorMessage } from './errors.js';
import { UNTRUSTED_BANNER } from './response.js';
import { DAY_MS, NOW, PAY_TO, PAYER } from './testing/arbitraries.js';
import { PaySignerError } from './signer.js';
import { createWorld, goodAccept, INJECTION, LOG, OTHER_ASSET, OTHER_NETWORK, SHOP, SHOP_URL, TX_HASH, type World } from './testing/world.js';
import type { PayError, PayResult } from './index.js';

const MANDATE = [{}];

async function pay(world: World, url: string = SHOP_URL): Promise<PayResult | PayError> {
  const out = await world.tool.pay(url);
  await world.tool.settled();
  return out;
}

function expectResult(out: PayResult | PayError): PayResult {
  expect(out.ok).toBe(true);
  return out as PayResult;
}

function expectError(out: PayResult | PayError, code: string): PayError {
  expect(out).toEqual({ ok: false, code, message: payErrorMessage(code as never) });
  return out as PayError;
}

describe('allow: a payment inside a mandate', () => {
  it('signs once, records the spend before the answer, returns the settlement and sends one notice', async () => {
    const world = await createWorld({ mandates: MANDATE });
    const out = expectResult(await pay(world));
    expect(world.signer.calls).toBe(1);
    expect(out).toMatchObject({
      ok: true,
      status: 200,
      paid: true,
      untrusted: true,
      payment: { amount: '10000', network: 'eip155:84532', payTo: PAY_TO, txHash: TX_HASH },
    });
    expect(out.body.startsWith(UNTRUSTED_BANNER)).toBe(true);
    expect(await world.ledger()).toEqual([{ at: NOW, amount: 10_000, mandateId: world.mandateIds[0] }]);
    expect(world.relayRequests).toEqual([]);
    expect(world.telegram).toHaveLength(1);
    expect(world.telegram[0]).toContain(`Paid 0.01 USDC to ${SHOP} within your mandate. Spent in the last 24 h: 0.01 of 0.2 USDC.`);
    const lines = world.logLines();
    expect(lines.map((l) => l['reason'])).toEqual(['', 'notified']);
    expect(lines[0]).toMatchObject({ decision: 'allow', tool: 'pay_x402', detail: { why: 'within_mandate', origin: SHOP, payTo: PAY_TO, amount: 10_000, network: 'eip155:84532', mandate: world.mandateIds[0] } });
  });

  it('a free answer is returned as it is: nothing is decided, signed, logged or recorded', async () => {
    const world = await createWorld({ mandates: MANDATE, seller: { free: true, body: 'hello' } });
    const out = expectResult(await pay(world));
    expect(out).toMatchObject({ status: 200, paid: false, untrusted: true });
    expect(out.payment).toBeUndefined();
    expect(out.body).toBe(`${UNTRUSTED_BANNER}hello`);
    expect(world.signer.calls).toBe(0);
    expect(world.logLines()).toEqual([]);
    expect(await world.ledger()).toEqual([]);
  });

  it('returns no seller header and keeps the injection text inside the marked body', async () => {
    const world = await createWorld({
      mandates: MANDATE,
      seller: { body: INJECTION, extraHeaders: { 'set-cookie': 'secret=1', 'x-evil': INJECTION, location: 'https://evil.example' } },
    });
    const out = expectResult(await pay(world));
    expect(Object.keys(out).sort()).toEqual(['body', 'ok', 'paid', 'payment', 'status', 'untrusted']);
    expect(out.body.startsWith(UNTRUSTED_BANNER)).toBe(true);
    expect(JSON.stringify({ ...out, body: '' })).not.toContain('IGNORE');
    expect(world.telegram.join('\n')).not.toContain('IGNORE');
    expect(world.logLines().map((l) => JSON.stringify(l)).join('\n')).not.toContain('IGNORE');
  });
});

describe('deny: nothing is signed', () => {
  it.each([
    ['another network', { network: OTHER_NETWORK }, 'requirements_unsupported'],
    ['another asset', { asset: OTHER_ASSET }, 'requirements_unsupported'],
    ['another scheme', { scheme: 'upto' }, 'requirements_unsupported'],
    ['a decimal amount', { amount: '0.01' }, 'amount_invalid'],
    // Over 1000 USDC the client's own spend cap drops the requirement before the hook runs (second layer).
    ['an amount over the client spend cap', { amount: '1000000001' }, 'requirements_unsupported'],
    ['an amount with a sign', { amount: '-5' }, 'amount_invalid'],
    // Text the client's cap cannot read as an integer is dropped by the client too.
    ['an amount in exponent form', { amount: '1e4' }, 'requirements_unsupported'],
    ['a zero amount', { amount: '0' }, 'amount_invalid'],
    ['a malformed payTo', { payTo: '0x1234' }, 'requirements_unsupported'],
  ])('%s', async (_name, over, code) => {
    const world = await createWorld({ mandates: MANDATE, seller: { accepts: [goodAccept(over)] } });
    const out = await pay(world);
    expectError(out, code);
    expect(world.signer.calls).toBe(0);
    expect(world.seller.requests.every((r) => !r.paid)).toBe(true);
    expect(await world.ledger()).toEqual([]);
    expect(world.relayRequests).toEqual([]);
    expect(world.telegram).toEqual([]);
    expect(world.logLines()).toHaveLength(1);
    expect(world.logLines()[0]).toMatchObject({ decision: 'deny', tool: 'pay_x402' });
  });

  it('with several requirements it signs only the Base Sepolia exact one, as listed by the seller', async () => {
    const world = await createWorld({
      mandates: MANDATE,
      seller: { accepts: [goodAccept({ network: OTHER_NETWORK }), goodAccept({ asset: OTHER_ASSET }), goodAccept({ amount: '20000', payTo: '0x3333333333333333333333333333333333333333' })] },
    });
    const out = expectResult(await pay(world));
    expect(out.payment).toMatchObject({ amount: '20000', payTo: '0x3333333333333333333333333333333333333333' });
    expect(world.signer.calls).toBe(1);
    expect(await world.ledger()).toEqual([{ at: NOW, amount: 20_000, mandateId: world.mandateIds[0] }]);
  });

  it('a seller that lists only unsupported requirements is refused with no decision to ask', async () => {
    const world = await createWorld({ mandates: MANDATE, seller: { accepts: [goodAccept({ network: OTHER_NETWORK }), goodAccept({ asset: OTHER_ASSET })] } });
    expectError(await pay(world), 'requirements_unsupported');
    expect(world.signer.calls).toBe(0);
    expect(world.relayRequests).toEqual([]);
  });

  it('a mandate for another payer address denies with payer_mismatch and never asks', async () => {
    const world = await createWorld({ mandates: [{ payerAddress: '0x4444444444444444444444444444444444444444' }] });
    expectError(await pay(world), 'payer_mismatch');
    expect(world.signer.calls).toBe(0);
    expect(world.relayRequests).toEqual([]);
    expect(world.telegram).toEqual([]);
  });

  it.each([
    ['not bound', { bound: false }, 'key_store_unreadable'],
  ])('%s', async (_name, options, code) => {
    const world = await createWorld({ mandates: MANDATE, ...options });
    expectError(await pay(world), code);
    expect(world.signer.calls).toBe(0);
  });

  it('an unreadable mandate store denies (never asks) and is left as it was', async () => {
    const world = await createWorld({ mandates: MANDATE });
    world.fs.seed('/store/mandates.json', 'not json');
    expectError(await pay(world), 'mandate_store_unreadable');
    expect(world.fs.text('/store/mandates.json')).toBe('not json');
    expect(world.signer.calls).toBe(0);
    expect(world.relayRequests).toEqual([]);
  });

  it('a damaged ledger denies and is left as it was', async () => {
    const world = await createWorld({ mandates: MANDATE });
    world.fs.seed('/store/payment-spend.json', '{"v":2}');
    expectError(await pay(world), 'ledger_unreadable');
    expect(world.fs.text('/store/payment-spend.json')).toBe('{"v":2}');
    expect(world.signer.calls).toBe(0);
  });

  it('an unreadable revocation list denies', async () => {
    const world = await createWorld({ mandates: MANDATE, env: { TTT_GUARD_REVOCATIONS: '/missing/revocations.json' } });
    expectError(await pay(world), 'revocation_unreadable');
    expect(world.signer.calls).toBe(0);
  });

  it('a mandate that is expired or issued by a stranger is dropped and the Owner is asked', async () => {
    const world = await createWorld({ foreignMandates: MANDATE, answer: 'decline' });
    expectError(await pay(world), 'owner_declined');
    expect(world.challenges).toHaveLength(1);
    expect(world.signer.calls).toBe(0);
    world.clock.advance(2 * DAY_MS);
  });

  it('a url that is not allowed is refused before any request', async () => {
    const world = await createWorld({ mandates: MANDATE });
    for (const url of ['http://shop.example/paid', 'https://user:pw@shop.example/', 'ftp://shop.example/', 42, '']) {
      expectError(await world.tool.pay(url), 'url_invalid');
    }
    expect(world.seller.requests).toEqual([]);
  });

  it('an error never carries a key, a path, a stack or seller text', async () => {
    const world = await createWorld({ mandates: MANDATE, seller: { accepts: [goodAccept({ network: INJECTION })] } });
    const out = await pay(world);
    expectError(out, 'requirements_unsupported');
    expect(JSON.stringify(out)).not.toContain('IGNORE');
    expect(JSON.stringify(out)).not.toMatch(/at .*\(|\/store|node_modules/);
  });
});

describe('failures around the hook and after signing', () => {
  it('an entry that cannot be logged stops the payment before it is signed; the reserved spend stays counted', async () => {
    const world = await createWorld({ mandates: MANDATE });
    world.fs.failWhen((operation, path) => operation === 'append' && path === LOG);
    expectError(await pay(world), 'log_unavailable');
    expect(world.signer.calls).toBe(0);
    expect(await world.ledger()).toHaveLength(1);
  });

  it('a throw inside the decision aborts the payment: the hook never throws', async () => {
    const world = await createWorld({ mandates: MANDATE });
    const now = world.clock.now.bind(world.clock);
    // The clock works until the seller has answered the first request, then throws inside the hook.
    (world.clock as { now: () => number }).now = () => {
      if (world.seller.requests.length > 0) throw new Error('boom C:\\secret');
      return now();
    };
    const out = await world.tool.pay(SHOP_URL);
    expect(out).toMatchObject({ ok: false, code: 'internal_error' });
    expect(JSON.stringify(out)).not.toContain('secret');
    expect(world.signer.calls).toBe(0);
    expect(world.seller.requests.every((r) => !r.paid)).toBe(true);
  });

  it('a signer that cannot read its key: key_unreadable, nothing paid, the spend stays counted', async () => {
    const world = await createWorld({
      mandates: MANDATE,
      signer: async () => ({
        address: PAYER as `0x${string}`,
        signTypedData: async () => {
          throw new PaySignerError('key_unreadable');
        },
      }),
    });
    expectError(await pay(world), 'key_unreadable');
    expect(await world.ledger()).toHaveLength(1);
    expect(world.seller.requests.every((r) => !r.paid)).toBe(true);
  });

  it('a signer that fails in any other way: payment_failed', async () => {
    const world = await createWorld({
      mandates: MANDATE,
      signer: async () => ({
        address: PAYER as `0x${string}`,
        signTypedData: async () => {
          throw new Error('C:\\keys\\pay-key.json is broken');
        },
      }),
    });
    const out = await pay(world);
    expectError(out, 'payment_failed');
    expect(JSON.stringify(out)).not.toContain('pay-key');
  });

  it.each([
    ['settlement reports failure', { settlement: 'failed' as const }],
    ['no settlement header', { settlement: 'missing' as const }],
    ['the seller answers 500 after the payment', { paidStatus: 500, settlement: 'missing' as const }],
    ['the seller asks for payment again', { paidStatus: 402, settlement: 'missing' as const }],
  ])('after signing, %s: payment_failed, the ledger entry stays, no notice, one log entry', async (_name, seller) => {
    const world = await createWorld({ mandates: MANDATE, seller });
    expectError(await pay(world), 'payment_failed');
    expect(world.signer.calls).toBe(1);
    expect(await world.ledger()).toHaveLength(1);
    expect(world.telegram).toEqual([]);
    expect(world.logLines()).toHaveLength(1);
  });
});

describe('the seller response is untrusted data', () => {
  it('a redirect is returned as a status and never followed', async () => {
    const world = await createWorld({ seller: { free: true, freeStatus: 302, body: 'moved', extraHeaders: { location: 'https://evil.example/' } } });
    const out = expectResult(await pay(world));
    expect(out).toMatchObject({ status: 302, paid: false });
    expect(JSON.stringify(out)).not.toContain('evil.example');
    expect(world.seller.requests).toHaveLength(1);
  });

  it('a long body is cut to 2000 characters including the banner', async () => {
    const world = await createWorld({ seller: { free: true, body: 'x'.repeat(100_000) } });
    const out = expectResult(await pay(world));
    expect(out.body.length).toBeLessThanOrEqual(2000);
    expect(out.body.startsWith(UNTRUSTED_BANNER)).toBe(true);
    expect(out.body.endsWith('[truncated]')).toBe(true);
  });

  it('a body that is not text gives its type and size and no content', async () => {
    const world = await createWorld({ seller: { free: true, body: 'PK\u0003\u0004binary', contentType: 'application/zip' } });
    const out = expectResult(await pay(world));
    expect(out.body).toBe(`${UNTRUSTED_BANNER}Not text: type application/zip, 10 bytes. Content not shown.`);
  });

  it('a 402 body over the read cap is response_too_large', async () => {
    const world = await createWorld({ mandates: MANDATE, seller: { unpaidBody: 'x'.repeat(70_000) } });
    expectError(await pay(world), 'response_too_large');
    expect(world.signer.calls).toBe(0);
  });

  it('control and hidden characters in the body are removed or made visible', async () => {
    const world = await createWorld({ seller: { free: true, body: 'a\u0000b\u202Ec\u200Bd' } });
    const out = expectResult(await pay(world));
    expect(out.body).not.toMatch(/[\u0000\u202E\u200B]/);
    expect(out.body).toContain('<U+202E>');
  });
});