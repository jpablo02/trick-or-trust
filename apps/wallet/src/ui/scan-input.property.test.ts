import { BIND_PAYLOAD_PREFIX, decodeBindPayload, encodeBindPayload } from '@trick-or-trust/guard/wire';
import { jwkToDid } from '@trick-or-trust/seal';
import type { PublicJwk } from '@trick-or-trust/seal';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { classifyScanned } from './scan-input.js';

const RELAY = 'https://relay.example';
const OFFER_ID = 'A'.repeat(43);

let goodText = '';

beforeAll(async () => {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as PublicJwk);
  if (!r.ok) throw new Error('did');
  goodText = encodeBindPayload({ did: r.value, relay: RELAY, id: OFFER_ID });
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
