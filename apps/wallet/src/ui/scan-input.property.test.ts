import {
  BIND_PAYLOAD_PREFIX,
  CONNECT_PAYLOAD_PREFIX,
  MANDATE_PAYLOAD_PREFIX,
  decodeBindPayload,
  decodeConnectPayload,
  decodeMandatePayload,
  encodeBindPayload,
  encodeConnectPayload,
  encodeMandatePayload,
} from '@trick-or-trust/guard/wire';
import { jwkToDid } from '@trick-or-trust/seal';
import type { PublicJwk } from '@trick-or-trust/seal';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { classifyScanned } from './scan-input.js';

const RELAY = 'https://relay.example';
const OFFER_ID = 'A'.repeat(43);

let goodText = '';
let goodDid = '';
let goodMandateText = '';
let goodConnectText = '';
const PAYER = '0x' + 'ab'.repeat(20);

beforeAll(async () => {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as PublicJwk);
  if (!r.ok) throw new Error('did');
  goodDid = r.value;
  goodText = encodeBindPayload({ did: r.value, relay: RELAY, id: OFFER_ID });
  goodMandateText = encodeMandatePayload({ did: r.value, relay: RELAY, id: OFFER_ID, payer: PAYER });
  goodConnectText = encodeConnectPayload({
    did: r.value,
    relay: RELAY,
    bindingId: OFFER_ID,
    mandateId: 'B'.repeat(43),
    payer: PAYER,
    counterparty: 'https://shop.example',
    maxPerPayment: '20000',
    maxPerDay: '100000',
    days: '90',
  });
});

const ws = fc.array(fc.constantFrom(' ', '\t', '\n', '\r'), { maxLength: 4 }).map((a) => a.join(''));

const body = (): fc.Arbitrary<string> =>
  fc.oneof(
    fc.string({ maxLength: 80 }),
    fc.string({ maxLength: 120 }).map((s) => BIND_PAYLOAD_PREFIX + s),
    fc.constant(goodText),
    fc.constantFrom('did', 'relay', 'id', 'v').map((k) => goodText.replace(new RegExp(`${k}=[^&]*&?`), '')),
    fc.string({ maxLength: 20 }).map((s) => goodText + s),
    fc.string({ maxLength: 20 }).map((s) => s + goodText),
  );

const raws = fc.tuple(ws, body(), ws).map(([a, b, c]) => a + b + c);

// Feature: wallet-approval-flow-ux, Property 10: The Scan screen routes by what the text is
describe('Property 10: The Scan screen routes by what the text is', () => {
  it('**Validates: Requirements 10.1, 10.4, 10.5, 16.9** routes by prefix and decodeBindPayload', () => {
    fc.assert(
      fc.property(raws, (raw) => {
        const text = raw.trim();
        const result = classifyScanned(raw);
        if (!text.startsWith(BIND_PAYLOAD_PREFIX)) {
          expect(result).toEqual({ kind: 'offer' });
          return;
        }
        const decoded = decodeBindPayload(text);
        if (decoded.ok) {
          expect(result).toEqual({ kind: 'bind', text });
          // The bind text carries the same payload decodeBindPayload returns for the raw input's trimmed text.
          expect(decodeBindPayload((result as { text: string }).text)).toEqual(decoded);
        } else {
          expect(result).toEqual({ kind: 'bind_invalid' });
        }
      }),
      { numRuns: 200 },
    );
  });

  it('**Validates: Requirements 10.1, 10.4, 10.5, 16.9** never throws for any string', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 200 }), (raw) => {
        expect(['bind', 'bind_invalid', 'offer']).toContain(classifyScanned(raw).kind);
      }),
      { numRuns: 100 },
    );
  });
});

// Test-local oracle of the routing rules before one-qr-connect (trim, mandate prefix, bind prefix, else offer).
function oldClassify(raw: string): { kind: string; text?: string } {
  const text = raw.trim();
  if (text.startsWith(MANDATE_PAYLOAD_PREFIX)) {
    return decodeMandatePayload(text).ok ? { kind: 'mandate', text } : { kind: 'mandate_invalid' };
  }
  if (!text.startsWith(BIND_PAYLOAD_PREFIX)) return { kind: 'offer' };
  return decodeBindPayload(text).ok ? { kind: 'bind', text } : { kind: 'bind_invalid' };
}

const mandateBody = (): fc.Arbitrary<string> =>
  fc.oneof(
    fc.constant(goodMandateText),
    fc.string({ maxLength: 120 }).map((s) => MANDATE_PAYLOAD_PREFIX + s),
    fc.constantFrom('did', 'relay', 'id', 'payer', 'v').map((k) => goodMandateText.replace(new RegExp(`${k}=[^&]*&?`), '')),
    fc.string({ maxLength: 20 }).map((s) => goodMandateText + s),
    fc.string({ maxLength: 80 }),
  );

const connectBody = (): fc.Arbitrary<string> =>
  fc.oneof(
    fc.constant(goodConnectText),
    fc.string({ maxLength: 200 }).map((s) => CONNECT_PAYLOAD_PREFIX + s),
    fc
      .constantFrom('v', 'did', 'relay', 'bid', 'mid', 'payer', 'cp', 'maxpp', 'maxpd', 'days')
      .map((k) => goodConnectText.replace(new RegExp(`${k}=[^&]*&?`), '')),
    fc.string({ maxLength: 20 }).map((s) => goodConnectText + s),
    fc.string({ maxLength: 20 }).map((s) => goodConnectText + '&' + s),
    fc.string({ maxLength: 20 }).map((s) => s + goodConnectText),
    fc.string({ maxLength: 80 }),
  );

// Feature: one-qr-connect, Property 8: Scan routing classifies by prefix and validity, exhaustively
describe('Property 8: Scan routing classifies by prefix and validity, exhaustively', () => {
  it('**Validates: Requirements 3.9** connect prefix routes by decodeConnectPayload; other text keeps its old class', () => {
    expect(decodeConnectPayload(goodConnectText).ok).toBe(true);
    expect(goodDid).not.toBe('');
    let connectSeen = 0;
    let invalidSeen = 0;
    fc.assert(
      fc.property(fc.tuple(ws, fc.oneof(connectBody(), body(), mandateBody()), ws), ([a, b, c]) => {
        const raw = a + b + c;
        const text = raw.trim();
        const result = classifyScanned(raw);
        if (text.startsWith(CONNECT_PAYLOAD_PREFIX)) {
          if (decodeConnectPayload(text).ok) {
            connectSeen++;
            expect(result).toEqual({ kind: 'connect', text });
          } else {
            invalidSeen++;
            expect(result).toEqual({ kind: 'connect_invalid' });
          }
        } else {
          expect(result).toEqual(oldClassify(raw));
        }
      }),
      { numRuns: 300 },
    );
    expect(connectSeen).toBeGreaterThan(0);
    expect(invalidSeen).toBeGreaterThan(0);
  });

  it('**Validates: Requirements 3.9** bind and mandate prefixes never route to connect; never throws', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string({ maxLength: 100 }).map((s) => BIND_PAYLOAD_PREFIX + s),
          fc.string({ maxLength: 100 }).map((s) => MANDATE_PAYLOAD_PREFIX + s),
          fc.string({ unit: 'binary', maxLength: 200 }),
        ),
        (s) => {
          const kind = classifyScanned(s).kind;
          if (!s.trim().startsWith(CONNECT_PAYLOAD_PREFIX)) {
            expect(kind).not.toBe('connect');
            expect(kind).not.toBe('connect_invalid');
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

// Feature: one-qr-connect, Property 7: Bind and Mandate payload behavior is preserved (routing half)
describe('Property 7 (routing half): bind and mandate texts route as before', () => {
  it('**Validates: Requirements 3.9, 11.1, 11.2** matches the pre-Connect oracle', () => {
    fc.assert(
      fc.property(fc.tuple(ws, fc.oneof(body(), mandateBody()), ws), ([a, b, c]) => {
        const raw = a + b + c;
        const text = raw.trim();
        fc.pre(text.startsWith(BIND_PAYLOAD_PREFIX) || text.startsWith(MANDATE_PAYLOAD_PREFIX));
        expect(classifyScanned(raw)).toEqual(oldClassify(raw));
      }),
      { numRuns: 200 },
    );
  });
});
