// Feature: one-qr-connect, Property 7: Bind and Mandate payload behavior is preserved (wire half).
// **Validates: Requirements 3.8, 11.1, 11.2**
// The oracle below is a test-local copy of the original encode/decode logic of bind-payload.ts and
// mandate-payload.ts. If either module changes behavior, the real functions stop matching this copy.
import { didToJwk, jwkToDid } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  decodeBindPayload,
  encodeBindPayload,
  MAX_BIND_PAYLOAD_LENGTH,
  type BindPayload,
} from './bind-payload.js';
import {
  decodeMandatePayload,
  encodeMandatePayload,
  MAX_MANDATE_PAYLOAD_LENGTH,
  type MandatePayload,
} from './mandate-payload.js';

// ---- Oracle: copy of the original behavior -------------------------------------------------------
const O_ID = /^[A-Za-z0-9_-]{43}$/;
const oIsOfferId = (v: unknown): boolean => typeof v === 'string' && O_ID.test(v);
function oIsRelayOrigin(value: unknown): boolean {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const schemeOk =
    url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost');
  return schemeOk && url.username === '' && url.password === '' && url.origin === value;
}

const O_BIND_PREFIX = 'trickortrust://bind?';
const oEncodeBind = (p: BindPayload): string =>
  `${O_BIND_PREFIX}v=1&did=${encodeURIComponent(p.did)}` +
  `&relay=${encodeURIComponent(p.relay)}&id=${encodeURIComponent(p.id)}`;

function oDecodeBind(input: unknown): unknown {
  const fail = (error: string) => ({ ok: false, error });
  try {
    if (typeof input !== 'string') return fail('unparsable');
    if (input.length > 4096) return fail('too_long');
    if (!input.startsWith(O_BIND_PREFIX)) return fail('unparsable');
    const params = new URLSearchParams(input.slice(O_BIND_PREFIX.length));
    for (const name of ['v', 'did', 'relay', 'id']) {
      if (params.getAll(name).length > 1) return fail('unparsable');
    }
    if (params.get('v') !== '1') return fail('unparsable');
    const did = params.get('did');
    const relay = params.get('relay');
    const id = params.get('id');
    if (!did || !relay || !id) return fail('missing_field');
    if (!didToJwk(did).ok) return fail('bad_did');
    if (!oIsRelayOrigin(relay)) return fail('bad_relay');
    if (!oIsOfferId(id)) return fail('bad_id');
    return { ok: true, value: { did, relay, id } };
  } catch {
    return fail('unparsable');
  }
}

const O_MANDATE_PREFIX = 'trickortrust://mandate?';
const O_MANDATE_FIELDS = ['v', 'did', 'relay', 'id', 'payer'];
const O_PAYER = /^0x[0-9a-fA-F]{40}$/;
const oEncodeMandate = (p: MandatePayload): string =>
  `${O_MANDATE_PREFIX}v=1&did=${encodeURIComponent(p.did)}` +
  `&relay=${encodeURIComponent(p.relay)}&id=${encodeURIComponent(p.id)}` +
  `&payer=${encodeURIComponent(p.payer)}`;

function oDecodeMandate(input: unknown): unknown {
  const fail = (error: string) => ({ ok: false, error });
  try {
    if (typeof input !== 'string') return fail('unparsable');
    if (input.length > 4096) return fail('too_long');
    if (!input.startsWith(O_MANDATE_PREFIX)) return fail('unparsable');
    const params = new URLSearchParams(input.slice(O_MANDATE_PREFIX.length));
    for (const name of params.keys()) {
      if (!O_MANDATE_FIELDS.includes(name)) return fail('unparsable');
    }
    for (const name of O_MANDATE_FIELDS) {
      if (params.getAll(name).length > 1) return fail('duplicate_field');
    }
    const v = params.get('v');
    const did = params.get('did');
    const relay = params.get('relay');
    const id = params.get('id');
    const payer = params.get('payer');
    if (!v || !did || !relay || !id || !payer) return fail('missing_field');
    if (v !== '1') return fail('unparsable');
    if (!did.startsWith('did:jwk:') || !didToJwk(did).ok) return fail('bad_did');
    if (!oIsRelayOrigin(relay)) return fail('bad_relay');
    if (!oIsOfferId(id)) return fail('bad_id');
    if (!O_PAYER.test(payer)) return fail('bad_payer');
    return { ok: true, value: { did, relay, id, payer } };
  } catch {
    return fail('unparsable');
  }
}

// ---- Generators ----------------------------------------------------------------------------------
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
  .tuple(
    fc.array(labelArb, { minLength: 1, maxLength: 3 }),
    fc.option(fc.integer({ min: 1, max: 65535 }), { nil: undefined }),
  )
  .map(([labels, port]) => `https://${labels.join('.')}.example${port ? `:${port}` : ''}`);
const HEX = '0123456789abcdefABCDEF'.split('');
const payerArb = fc
  .array(fc.constantFrom(...HEX), { minLength: 40, maxLength: 40 })
  .map((c) => `0x${c.join('')}`);

const bindArb: fc.Arbitrary<BindPayload> = fc.record({ did: didArb, relay: relayArb, id: b64(43) });
const mandateArb: fc.Arbitrary<MandatePayload> = fc.record({
  did: didArb,
  relay: relayArb,
  id: b64(43),
  payer: payerArb,
});

/** Arbitrary values: valid payloads, fields replaced by junk, extra/duplicate fields, truncation, noise. */
const junk = fc.oneof(fc.string({ maxLength: 20 }), fc.constantFrom('', '1', '2', 'did:jwk:x'));
const mutate = (text: string) =>
  fc.oneof(
    fc.tuple(fc.nat(text.length), fc.string({ minLength: 1, maxLength: 4 })).map(([i, s]) => text.slice(0, i) + s + text.slice(i)),
    fc.nat(text.length).map((i) => text.slice(0, i)),
    junk.map((s) => `${text}&extra=${encodeURIComponent(s)}`),
    fc.constantFrom('v', 'did', 'relay', 'id', 'payer').chain((k) => junk.map((s) => `${text}&${k}=${encodeURIComponent(s)}`)),
    fc.constantFrom('v=1', 'did=', 'relay=', 'id=', 'payer=').map((k) => text.replace(k, '')),
    fc.constant(text.replace('v=1', 'v=2')),
    fc.integer({ min: 1, max: 5000 }).map((n) => text + '&'.repeat(n)),
  );
const inputArb = (valid: fc.Arbitrary<string>, prefix: string): fc.Arbitrary<unknown> =>
  fc.oneof(
    { weight: 3, arbitrary: valid },
    { weight: 4, arbitrary: valid.chain(mutate) },
    { weight: 2, arbitrary: fc.string({ maxLength: 5000 }).map((s) => `${prefix}${s}`) },
    { weight: 1, arbitrary: fc.string({ maxLength: 200 }) },
    { weight: 1, arbitrary: fc.anything() },
  );

describe('Feature: one-qr-connect, Property 7: Bind and Mandate payload behavior is preserved', () => {
  it('encodeBindPayload matches the original encoder byte for byte', () => {
    fc.assert(fc.property(bindArb, (p) => {
      expect(encodeBindPayload(p)).toBe(oEncodeBind(p));
    }), { numRuns: 200 });
  });

  it('encodeMandatePayload matches the original encoder byte for byte', () => {
    fc.assert(fc.property(mandateArb, (p) => {
      expect(encodeMandatePayload(p)).toBe(oEncodeMandate(p));
    }), {
      numRuns: 200,
    });
  });

  it('decodeBindPayload matches the original decoder on valid, mutated and arbitrary input', () => {
    fc.assert(
      fc.property(inputArb(bindArb.map(oEncodeBind), O_BIND_PREFIX), (input) => {
        expect(decodeBindPayload(input)).toEqual(oDecodeBind(input));
      }),
      { numRuns: 500 },
    );
  });

  it('decodeMandatePayload matches the original decoder on valid, mutated and arbitrary input', () => {
    fc.assert(
      fc.property(inputArb(mandateArb.map(oEncodeMandate), O_MANDATE_PREFIX), (input) => {
        expect(decodeMandatePayload(input)).toEqual(oDecodeMandate(input));
      }),
      { numRuns: 500 },
    );
  });

  it('round trips and the length limits are unchanged', () => {
    expect(MAX_BIND_PAYLOAD_LENGTH).toBe(4096);
    expect(MAX_MANDATE_PAYLOAD_LENGTH).toBe(4096);
    fc.assert(
      fc.property(bindArb, mandateArb, (b, m) => {
        expect(decodeBindPayload(encodeBindPayload(b))).toEqual({ ok: true, value: b });
        expect(decodeMandatePayload(encodeMandatePayload(m))).toEqual({ ok: true, value: m });
      }),
      { numRuns: 100 },
    );
  });

  it('keeps known outputs for fixed inputs', () => {
    const did = didOrThrow();
    const relay = 'https://relay.example.com';
    const id = 'A'.repeat(43);
    const payer = `0x${'a'.repeat(40)}`;
    const enc = encodeURIComponent(did);
    expect(encodeBindPayload({ did, relay, id })).toBe(
      `trickortrust://bind?v=1&did=${enc}&relay=https%3A%2F%2Frelay.example.com&id=${id}`,
    );
    expect(encodeMandatePayload({ did, relay, id, payer })).toBe(
      `trickortrust://mandate?v=1&did=${enc}&relay=https%3A%2F%2Frelay.example.com&id=${id}&payer=${payer}`,
    );
    // Bind ignores unknown fields; Mandate rejects them.
    const bind = encodeBindPayload({ did, relay, id });
    expect(decodeBindPayload(`${bind}&extra=1`)).toEqual({ ok: true, value: { did, relay, id } });
    expect(decodeMandatePayload(`${encodeMandatePayload({ did, relay, id, payer })}&extra=1`)).toEqual({
      ok: false,
      error: 'unparsable',
    });
    expect(decodeBindPayload(`${bind}&id=${id}`)).toEqual({ ok: false, error: 'unparsable' });
    expect(decodeMandatePayload(`${encodeMandatePayload({ did, relay, id, payer })}&id=${id}`)).toEqual({
      ok: false,
      error: 'duplicate_field',
    });
  });
});

function didOrThrow(): string {
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'B'.repeat(43) });
  if (!r.ok) throw new Error('test setup');
  return r.value;
}
