// Feature: agent-payments, mandate offer text (task 3.7)
// **Validates: Requirements 8.2**
import { jwkToDid } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decodeBindPayload } from './bind-payload.js';
import {
  decodeMandatePayload,
  encodeMandatePayload,
  MAX_MANDATE_PAYLOAD_LENGTH,
  type MandatePayload,
} from './mandate-payload.js';

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'.split('');
const b64 = (len: number) =>
  fc.array(fc.constantFrom(...B64URL), { minLength: len, maxLength: len }).map((c) => c.join(''));
const didArb = fc.tuple(b64(43), b64(43)).map(([x, y]) => {
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x, y });
  if (!r.ok) throw new Error('did generation failed');
  return r.value;
});
const labelArb = fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/);
const relayArb = fc
  .tuple(fc.array(labelArb, { minLength: 1, maxLength: 3 }), fc.option(fc.integer({ min: 1, max: 65535 }), { nil: undefined }))
  .map(([labels, port]) => `https://${labels.join('.')}.example${port ? `:${port}` : ''}`);
const HEX = '0123456789abcdefABCDEF'.split('');
const payerArb = fc.array(fc.constantFrom(...HEX), { minLength: 40, maxLength: 40 }).map((c) => `0x${c.join('')}`);
const payloadArb: fc.Arbitrary<MandatePayload> = fc.record({ did: didArb, relay: relayArb, id: b64(43), payer: payerArb });

const query = (fields: [string, string][]): string =>
  `trickortrust://mandate?${fields.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
const fieldsOf = (p: MandatePayload): [string, string][] => [
  ['v', '1'],
  ['did', p.did],
  ['relay', p.relay],
  ['id', p.id],
  ['payer', p.payer],
];

describe('Feature: agent-payments, mandate payload round trip and total rejection', () => {
  it('decode(encode(x)) equals x; the text is one line and is never a binding offer', () => {
    fc.assert(
      fc.property(payloadArb, (p) => {
        const text = encodeMandatePayload(p);
        expect(text.startsWith('trickortrust://mandate?')).toBe(true);
        expect(text).not.toMatch(/\s/);
        expect(decodeMandatePayload(text)).toEqual({ ok: true, value: p });
        expect(decodeBindPayload(text).ok).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  it('rejects a missing field', () => {
    fc.assert(
      fc.property(payloadArb, fc.constantFrom('v', 'did', 'relay', 'id', 'payer'), (p, drop) => {
        const r = decodeMandatePayload(query(fieldsOf(p).filter(([k]) => k !== drop)));
        expect(r).toEqual({ ok: false, error: 'missing_field' });
      }),
      { numRuns: 100 },
    );
  });

  it('rejects a duplicated field, even with the same value', () => {
    fc.assert(
      fc.property(payloadArb, fc.constantFrom('v', 'did', 'relay', 'id', 'payer'), fc.boolean(), (p, dup, same) => {
        const fields = fieldsOf(p);
        const original = fields.find(([k]) => k === dup)![1];
        fields.push([dup, same ? original : `${original}x`]);
        expect(decodeMandatePayload(query(fields))).toEqual({ ok: false, error: 'duplicate_field' });
      }),
      { numRuns: 100 },
    );
  });

  it('rejects a bad field with its own error', () => {
    const bad = fc.oneof(
      fc.tuple(fc.constant('did'), fc.oneof(fc.constant('did:key:z6Mk'), fc.constant('did:jwk:nope'), fc.string({ minLength: 1 }))),
      fc.tuple(fc.constant('relay'), fc.oneof(fc.constant('http://evil.example'), fc.constant('https://relay.example/'), fc.constant('https://u@relay.example'), fc.string({ minLength: 1 }))),
      fc.tuple(fc.constant('id'), fc.oneof(fc.constant('short'), b64(44), b64(42), fc.string({ minLength: 1, maxLength: 60 }))),
      fc.tuple(fc.constant('payer'), fc.oneof(fc.constant(`0x${'g'.repeat(40)}`), fc.constant(`0x${'a'.repeat(39)}`), fc.constant('a'.repeat(42)), fc.string({ minLength: 1, maxLength: 60 }))),
    );
    const errorOf: Record<string, string> = { did: 'bad_did', relay: 'bad_relay', id: 'bad_id', payer: 'bad_payer' };
    fc.assert(
      fc.property(payloadArb, bad, (p, [name, value]) => {
        const fields = fieldsOf(p).map(([k, v]): [string, string] => [k, k === name ? value : v]);
        const r = decodeMandatePayload(query(fields));
        if (r.ok) {
          // A random string can be valid by chance; then it must decode to exactly what was sent.
          expect(r.value[name as keyof MandatePayload]).toBe(value);
        } else {
          expect(r.error).toBe(errorOf[name]);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('rejects text over the length limit', () => {
    fc.assert(
      fc.property(payloadArb, fc.integer({ min: 1, max: 2000 }), (p, extra) => {
        const text = encodeMandatePayload(p);
        const long = text + '&'.repeat(MAX_MANDATE_PAYLOAD_LENGTH - text.length + extra);
        expect(decodeMandatePayload(long)).toEqual({ ok: false, error: 'too_long' });
      }),
      { numRuns: 100 },
    );
  });

  it('any malformed text returns an error and never throws', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string({ maxLength: 5000 }),
          fc.string().map((s) => `trickortrust://mandate?${s}`),
          fc.string().map((s) => `trickortrust://mandate?v=1&did=${s}&relay=${s}&id=${s}&payer=${s}`),
          payloadArb.chain((p) => {
            const text = encodeMandatePayload(p);
            return fc.tuple(fc.nat(text.length), fc.string({ minLength: 1, maxLength: 4 })).map(([i, s]) => text.slice(0, i) + s + text.slice(i));
          }),
          fc.anything(),
        ),
        (input) => {
          let r: ReturnType<typeof decodeMandatePayload> | undefined;
          expect(() => {
            r = decodeMandatePayload(input);
          }).not.toThrow();
          expect(typeof r!.ok).toBe('boolean');
          if (typeof input !== 'string') expect(r).toEqual({ ok: false, error: 'unparsable' });
          if (r!.ok) expect(decodeMandatePayload(encodeMandatePayload(r!.value))).toEqual(r);
          else expect(typeof r!.error).toBe('string');
        },
      ),
      { numRuns: 300 },
    );
  });

  it('fixed examples', () => {
    const p: MandatePayload = {
      did: 'did:jwk:' + 'e'.repeat(10),
      relay: 'https://relay.example.com',
      id: 'A'.repeat(43),
      payer: `0x${'a'.repeat(40)}`,
    };
    expect(decodeMandatePayload(encodeMandatePayload(p))).toEqual({ ok: false, error: 'bad_did' });
    expect(decodeMandatePayload('trickortrust://bind?v=1')).toEqual({ ok: false, error: 'unparsable' });
    expect(decodeMandatePayload(42)).toEqual({ ok: false, error: 'unparsable' });
    const good = encodeMandatePayload({ ...p, did: jwkToDidOrThrow() });
    expect(decodeMandatePayload(good).ok).toBe(true);
    expect(decodeMandatePayload(good.replace('v=1', 'v=2'))).toEqual({ ok: false, error: 'unparsable' });
    expect(decodeMandatePayload(`${good}&extra=1`)).toEqual({ ok: false, error: 'unparsable' });
  });
});

function jwkToDidOrThrow(): string {
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'B'.repeat(43) });
  if (!r.ok) throw new Error('test setup');
  return r.value;
}
