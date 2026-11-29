// Feature: one-qr-connect, Connect payload properties (task 2.2)
import { jwkToDid } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  type ConnectPayload,
  decodeConnectPayload,
  encodeConnectPayload,
  MAX_CONNECT_PAYLOAD_LENGTH,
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
// Port 443 is the https default, so a canonical origin never carries it.
const portArb = fc.option(fc.integer({ min: 1, max: 65535 }).filter((n) => n !== 443), { nil: undefined });
const originArb = fc
  .tuple(fc.array(labelArb, { minLength: 1, maxLength: 3 }), portArb)
  .map(([labels, port]) => `https://${labels.join('.')}.example${port ? `:${port}` : ''}`);
const HEX = '0123456789abcdefABCDEF'.split('');
const payerArb = fc.array(fc.constantFrom(...HEX), { minLength: 40, maxLength: 40 }).map((c) => `0x${c.join('')}`);
const amountArb = fc.oneof(
  fc.constant('0'),
  fc.bigInt({ min: 1n, max: 999_999_999_999_999_999n }).map((n) => n.toString()),
);
const daysArb = fc.integer({ min: 0, max: 999 }).map(String);

const payloadArb: fc.Arbitrary<ConnectPayload> = fc.record({
  did: didArb,
  relay: originArb,
  bindingId: b64(43),
  mandateId: b64(43),
  payer: payerArb,
  counterparty: originArb,
  maxPerPayment: amountArb,
  maxPerDay: amountArb,
  days: daysArb,
});

const NAMES = ['v', 'did', 'relay', 'bid', 'mid', 'payer', 'cp', 'maxpp', 'maxpd', 'days'] as const;
type Name = (typeof NAMES)[number];
const nameArb = fc.constantFrom(...NAMES);

const fieldsOf = (p: ConnectPayload): [Name, string][] => [
  ['v', '1'],
  ['did', p.did],
  ['relay', p.relay],
  ['bid', p.bindingId],
  ['mid', p.mandateId],
  ['payer', p.payer],
  ['cp', p.counterparty],
  ['maxpp', p.maxPerPayment],
  ['maxpd', p.maxPerDay],
  ['days', p.days],
];
const query = (fields: [string, string][]): string =>
  `trickortrust://connect?${fields.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;

describe('Feature: one-qr-connect, Property 5: Connect payload round-trips and ignores unknown fields', () => {
  // **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5**
  it('decode(encode(x)) equals x and encode(decode(text)) equals text', () => {
    fc.assert(
      fc.property(payloadArb, (p) => {
        const text = encodeConnectPayload(p);
        expect(text.startsWith('trickortrust://connect?v=1&')).toBe(true);
        expect(text).not.toMatch(/\s/);
        expect(text.length).toBeLessThanOrEqual(MAX_CONNECT_PAYLOAD_LENGTH);
        const decoded = decodeConnectPayload(text);
        expect(decoded).toEqual({ ok: true, value: p });
        if (decoded.ok) expect(encodeConnectPayload(decoded.value)).toBe(text);
      }),
      { numRuns: 200 },
    );
  });

  it('an extra undefined field, anywhere in the query, does not change the decoded value', () => {
    const extraName = fc.stringMatching(/^[a-z][a-z0-9_]{0,10}$/).filter((n) => !(NAMES as readonly string[]).includes(n));
    fc.assert(
      fc.property(payloadArb, extraName, fc.string({ maxLength: 40 }), fc.boolean(), (p, name, value, atStart) => {
        const text = encodeConnectPayload(p);
        const extra = `${name}=${encodeURIComponent(value)}`;
        const prefix = 'trickortrust://connect?';
        const withExtra = atStart ? `${prefix}${extra}&${text.slice(prefix.length)}` : `${text}&${extra}`;
        expect(decodeConnectPayload(withExtra)).toEqual(decodeConnectPayload(text));
        expect(decodeConnectPayload(withExtra)).toEqual({ ok: true, value: p });
      }),
      { numRuns: 100 },
    );
  });
});

describe('Feature: one-qr-connect, Property 6: Connect payload decoding is total and fails closed', () => {
  // **Validates: Requirements 3.6, 3.7**
  const corrupt: Record<Name, fc.Arbitrary<string>> = {
    v: fc.constantFrom('2', '0', '11', '1.0', 'x'),
    did: fc.constantFrom('did:key:z6Mk', 'did:jwk:nope', 'x'),
    relay: fc.constantFrom('http://evil.example', 'https://relay.example/', 'https://u@relay.example', 'x'),
    bid: fc.constantFrom('short', 'A'.repeat(44), 'A'.repeat(42), '!'.repeat(43)),
    mid: fc.constantFrom('short', 'A'.repeat(44), 'A'.repeat(42), '!'.repeat(43)),
    payer: fc.constantFrom(`0x${'g'.repeat(40)}`, `0x${'a'.repeat(39)}`, 'a'.repeat(42), `0x${'a'.repeat(41)}`),
    cp: fc.constantFrom('ftp://shop.example', 'https://shop.example/path', 'https://SHOP.example', 'https://shop.example:443', 'x'),
    maxpp: fc.constantFrom('-1', '1.5', '01', 'abc', '1'.repeat(19)),
    maxpd: fc.constantFrom('-1', '1.5', '01', 'abc', '1'.repeat(19)),
    days: fc.constantFrom('-1', '1.5', '01', 'abc', '1000'),
  };

  const malformedArb: fc.Arbitrary<string> = fc.oneof(
    // flipped version
    fc.tuple(payloadArb, corrupt.v).map(([p, v]) => query(fieldsOf(p).map(([k, x]): [string, string] => [k, k === 'v' ? v : x]))),
    // dropped required field
    fc.tuple(payloadArb, nameArb).map(([p, drop]) => query(fieldsOf(p).filter(([k]) => k !== drop))),
    // duplicated field, same or different value
    fc.tuple(payloadArb, nameArb, fc.boolean()).map(([p, dup, same]) => {
      const fields: [string, string][] = fieldsOf(p);
      const original = fields.find(([k]) => k === dup)![1];
      fields.push([dup, same ? original : `${original}x`]);
      return query(fields);
    }),
    // corrupted field value
    nameArb.chain((name) =>
      fc.tuple(payloadArb, corrupt[name]).map(([p, value]) =>
        query(fieldsOf(p).map(([k, x]): [string, string] => [k, k === name ? value : x])),
      ),
    ),
    // padded past the maximum length
    fc.tuple(payloadArb, fc.integer({ min: 1, max: 2000 })).map(([p, extra]) => {
      const text = encodeConnectPayload(p);
      return text + '&'.repeat(MAX_CONNECT_PAYLOAD_LENGTH - text.length + extra);
    }),
  );

  it('every malformed variant of a valid payload returns { ok: false } without throwing', () => {
    fc.assert(
      fc.property(malformedArb, (text) => {
        let r: ReturnType<typeof decodeConnectPayload> | undefined;
        expect(() => {
          r = decodeConnectPayload(text);
        }).not.toThrow();
        expect(r!.ok).toBe(false);
      }),
      { numRuns: 300 },
    );
  });

  it('arbitrary input never throws; non-strings fail; any success re-encodes to a decodable value', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string({ maxLength: 5000 }),
          fc.string().map((s) => `trickortrust://connect?${s}`),
          fc.string().map((s) => `trickortrust://connect?v=1&did=${s}&relay=${s}&bid=${s}&mid=${s}&payer=${s}&cp=${s}&maxpp=${s}&maxpd=${s}&days=${s}`),
          payloadArb.chain((p) => {
            const text = encodeConnectPayload(p);
            return fc.tuple(fc.nat(text.length), fc.string({ minLength: 1, maxLength: 4 })).map(([i, s]) => text.slice(0, i) + s + text.slice(i));
          }),
          fc.anything(),
        ),
        (input) => {
          let r: ReturnType<typeof decodeConnectPayload> | undefined;
          expect(() => {
            r = decodeConnectPayload(input);
          }).not.toThrow();
          expect(typeof r!.ok).toBe('boolean');
          if (typeof input !== 'string') expect(r).toEqual({ ok: false, error: 'unparsable' });
          if (r!.ok) expect(decodeConnectPayload(encodeConnectPayload(r!.value))).toEqual(r);
          else expect(typeof r!.error).toBe('string');
        },
      ),
      { numRuns: 300 },
    );
  });
});
