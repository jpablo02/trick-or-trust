import { jwkToDid } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CONNECT_PAYLOAD_PREFIX,
  MAX_CONNECT_PAYLOAD_LENGTH,
  decodeConnectPayload,
  encodeConnectPayload,
  type ConnectPayload,
} from './connect-payload.js';

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'.split('');
const b64 = (len: number) =>
  fc.array(fc.constantFrom(...B64URL), { minLength: len, maxLength: len }).map((c) => c.join(''));
const didArb = fc.tuple(b64(43), b64(43)).map(([x, y]) => {
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x, y });
  if (!r.ok) throw new Error('did generation failed');
  return r.value;
});
const labelArb = fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/);
const originArb = fc
  .array(labelArb, { minLength: 1, maxLength: 3 })
  .map((labels) => `https://${labels.join('.')}.example`);
const payerArb = fc
  .array(fc.constantFrom(...'0123456789abcdefABCDEF'.split('')), { minLength: 40, maxLength: 40 })
  .map((c) => `0x${c.join('')}`);
const amountArb = fc.bigInt({ min: 0n, max: 999_999_999_999_999_999n }).map((n) => n.toString());

const baseArb = fc.record({
  did: didArb,
  relay: originArb,
  bindingId: b64(43),
  mandateId: b64(43),
  payer: payerArb,
  counterparty: originArb,
  maxPerPayment: amountArb,
  maxPerDay: amountArb,
  days: fc.integer({ min: 0, max: 999 }).map(String),
});
const pushArb = fc.record({ pushId: b64(43), vapidKey: b64(87), pushSecret: b64(43) });
const payloadArb: fc.Arbitrary<ConnectPayload> = fc.oneof(
  baseArb,
  fc.tuple(baseArb, pushArb).map(([b, p]) => ({ ...b, ...p })),
);

describe('Feature: wallet-push, Property 1: Connect payload round-trip', () => {
  // **Validates: Requirements 2.2, 2.3, 2.5**
  it('decode(encode(x)) equals x, with or without push fields, and unknown keys are ignored', () => {
    fc.assert(
      fc.property(payloadArb, fc.stringMatching(/^[a-z]{3,8}$/), fc.string({ maxLength: 30 }), (p, key, value) => {
        const text = encodeConnectPayload(p);
        expect(text.length).toBeLessThanOrEqual(MAX_CONNECT_PAYLOAD_LENGTH);
        const decoded = decodeConnectPayload(text);
        expect(decoded).toEqual({ ok: true, value: p });
        if (decoded.ok) expect(encodeConnectPayload(decoded.value)).toBe(text);
        // 'zz' prefix keeps the generated key away from the known keys.
        const extra = `&zz${key}=${encodeURIComponent(value)}`;
        expect(decodeConnectPayload(text + extra)).toEqual({ ok: true, value: p });
      }),
      { numRuns: 200 },
    );
  });
});

describe('connect payload push fields', () => {
  const base = fc.sample(baseArb, { numRuns: 1, seed: 7 })[0]!;
  const push = { pushId: 'P'.repeat(43), vapidKey: 'K'.repeat(87), pushSecret: 'S'.repeat(43) };
  const full = encodeConnectPayload({ ...base, ...push });
  const old = encodeConnectPayload(base);
  const edit = (fn: (p: URLSearchParams) => void): string => {
    const params = new URLSearchParams(full.slice(CONNECT_PAYLOAD_PREFIX.length));
    fn(params);
    return CONNECT_PAYLOAD_PREFIX + params.toString();
  };

  it('parses an old payload without push fields as before', () => {
    expect(old).not.toMatch(/pid=|vk=|ps=/);
    expect(decodeConnectPayload(old)).toEqual({ ok: true, value: base });
  });

  it('encodes nothing when the push fields are only partly set', () => {
    expect(encodeConnectPayload({ ...base, pushId: push.pushId })).toBe(old);
  });

  it('drops the push fields when one or two are missing', () => {
    for (const drop of [['pid'], ['vk'], ['ps'], ['pid', 'vk'], ['vk', 'ps']]) {
      const r = decodeConnectPayload(edit((p) => drop.forEach((k) => p.delete(k))));
      expect(r).toEqual({ ok: true, value: base });
    }
  });

  it('drops the push fields when any is malformed', () => {
    for (const [k, v] of [['pid', 'short'], ['vk', 'K'.repeat(86)], ['ps', 'S'.repeat(44)], ['ps', '!'.repeat(43)]] as const) {
      expect(decodeConnectPayload(edit((p) => p.set(k, v)))).toEqual({ ok: true, value: base });
    }
  });

  it('rejects a duplicate pid, vk or ps', () => {
    for (const k of ['pid', 'vk', 'ps']) {
      expect(decodeConnectPayload(full + `&${k}=x`)).toEqual({ ok: false, error: 'duplicate_field' });
    }
  });
});
