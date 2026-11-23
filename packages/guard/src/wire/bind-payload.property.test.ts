// Feature: guard, Property 38
// **Validates: Requirements 16.18, 18.1, 18.2, 18.3**
import { jwkToDid } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_BIND_PAYLOAD_LENGTH, decodeBindPayload, encodeBindPayload } from './bind-payload.js';

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'.split('');
const b64 = (len: number) =>
  fc.array(fc.constantFrom(...B64URL), { minLength: len, maxLength: len }).map((c) => c.join(''));

const didArb = fc
  .tuple(b64(43), b64(43))
  .map(([x, y]) => {
    const r = jwkToDid({ kty: 'EC', crv: 'P-256', x, y });
    if (!r.ok) throw new Error('did generation failed');
    return r.value;
  });

const labelArb = fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/);
const relayArb = fc
  .tuple(
    fc.array(labelArb, { minLength: 1, maxLength: 3 }),
    fc.option(fc.integer({ min: 1, max: 65535 }), { nil: undefined }),
  )
  .map(([labels, port]) => `https://${labels.join('.')}.example${port ? `:${port}` : ''}`);

const payloadArb = fc.record({ did: didArb, relay: relayArb, id: b64(43) });

const decodesToTypedResult = (input: unknown) => {
  const r = decodeBindPayload(input);
  expect(typeof r.ok).toBe('boolean');
  if (!r.ok) expect(typeof r.error).toBe('string');
  return r;
};

describe('Property 38: bind payload round trip and total rejection', () => {
  it('decode(encode(x)) equals x for valid payloads', () => {
    fc.assert(
      fc.property(payloadArb, (p) => {
        expect(decodeBindPayload(encodeBindPayload(p))).toEqual({ ok: true, value: p });
      }),
      { numRuns: 100 },
    );
  });

  it('rejects any string longer than the limit with too_long', () => {
    fc.assert(
      fc.property(payloadArb, fc.integer({ min: 1, max: 3000 }), (p, extra) => {
        const long = encodeBindPayload(p) + 'x'.repeat(MAX_BIND_PAYLOAD_LENGTH + extra);
        expect(decodeBindPayload(long)).toEqual({ ok: false, error: 'too_long' });
      }),
      { numRuns: 100 },
    );
  });

  it('rejects payloads missing a field', () => {
    fc.assert(
      fc.property(payloadArb, fc.constantFrom('v', 'did', 'relay', 'id'), (p, drop) => {
        const fields: Record<string, string> = {
          v: '1',
          did: p.did,
          relay: p.relay,
          id: p.id,
        };
        delete fields[drop];
        const query = Object.entries(fields)
          .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
          .join('&');
        expect(decodeBindPayload(`trickortrust://bind?${query}`).ok).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  it('never throws and returns a typed result for arbitrary input', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string({ maxLength: 6000 }),
          fc.string().map((s) => `trickortrust://bind?${s}`),
          fc.string().map((s) => `trickortrust://bind?v=1&did=${s}&relay=${s}&id=${s}`),
          fc.anything(),
        ),
        (input) => {
          const r = decodesToTypedResult(input);
          if (typeof input !== 'string') expect(r.ok).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });
});

// Feature: wallet-approval-flow-ux, Property 9: The binding text is one line and round-trips
// **Validates: Requirements 8.1, 8.6, 16.4**
describe('Feature: wallet-approval-flow-ux, Property 9: The binding text is one line and round-trips', () => {
  it('encodeBindPayload has no white space or line breaks and decodes back to the payload', () => {
    fc.assert(
      fc.property(payloadArb, (p) => {
        const text = encodeBindPayload(p);
        expect(text).not.toMatch(/\s/);
        expect(text).not.toMatch(/[\r\n]/);
        expect(decodeBindPayload(text)).toEqual({ ok: true, value: p });
      }),
      { numRuns: 100 },
    );
  });
});
