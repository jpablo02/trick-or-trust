import { jwkToDid } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { buildApprovalLink, parseApprovalLink } from './approval-link.js';
import { decodeBindPayload, encodeBindPayload } from './bind-payload.js';
import { isPairingCode, isPostOfferBody, isPostResponseBody } from './relay-shapes.js';

const ID = 'A'.repeat(43);
const RELAY = 'https://relay.example.com';
const didResult = jwkToDid({ kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'B'.repeat(43) });
if (!didResult.ok) throw new Error('test setup');
const DID = didResult.value;

describe('approval link', () => {
  it('round-trips through the fragment', () => {
    const link = buildApprovalLink('https://wallet.example.com', { relay: RELAY, id: ID });
    expect(link.startsWith('https://wallet.example.com/#/approve?')).toBe(true);
    expect(parseApprovalLink(link)).toEqual({ ok: true, value: { relay: RELAY, id: ID } });
    expect(parseApprovalLink(link.slice(link.indexOf('#')))).toEqual({
      ok: true,
      value: { relay: RELAY, id: ID },
    });
  });

  it('rejects ids that are not 43 base64url characters', () => {
    for (const id of ['', 'short', ID + 'A', ID.slice(1) + '!', ID.slice(1) + '=']) {
      const hash = `#/approve?relay=${encodeURIComponent(RELAY)}&id=${encodeURIComponent(id)}`;
      expect(parseApprovalLink(hash).ok).toBe(false);
    }
  });

  it('rejects other routes, missing fields and bad origins', () => {
    expect(parseApprovalLink('#/other?id=' + ID).ok).toBe(false);
    expect(parseApprovalLink(`#/approve?id=${ID}`)).toEqual({ ok: false, error: 'missing_field' });
    expect(parseApprovalLink(`#/approve?relay=ftp%3A%2F%2Fx&id=${ID}`)).toEqual({
      ok: false,
      error: 'bad_relay',
    });
  });
});

describe('bind payload', () => {
  it('round-trips', () => {
    const value = { did: DID, relay: RELAY, id: ID };
    expect(decodeBindPayload(encodeBindPayload(value))).toEqual({ ok: true, value });
  });

  it('returns typed errors and never throws', () => {
    const good = encodeBindPayload({ did: DID, relay: RELAY, id: ID });
    expect(decodeBindPayload(good + 'x'.repeat(5000))).toEqual({ ok: false, error: 'too_long' });
    expect(decodeBindPayload('hello')).toEqual({ ok: false, error: 'unparsable' });
    expect(decodeBindPayload(42)).toEqual({ ok: false, error: 'unparsable' });
    expect(decodeBindPayload('trickortrust://bind?v=1&did=%E0%A4%A')).toEqual({
      ok: false,
      error: 'missing_field',
    });
    expect(decodeBindPayload(`trickortrust://bind?v=1&relay=${encodeURIComponent(RELAY)}&id=${ID}`)).toEqual({
      ok: false,
      error: 'missing_field',
    });
    expect(
      decodeBindPayload(encodeBindPayload({ did: 'did:jwk:nope', relay: RELAY, id: ID })),
    ).toEqual({ ok: false, error: 'bad_did' });
    expect(
      decodeBindPayload(encodeBindPayload({ did: DID, relay: 'http://evil.example', id: ID })),
    ).toEqual({ ok: false, error: 'bad_relay' });
    expect(decodeBindPayload(encodeBindPayload({ did: DID, relay: RELAY, id: 'short' }))).toEqual({
      ok: false,
      error: 'bad_id',
    });
  });
});

describe('relay shapes', () => {
  it('checks the pairing code format', () => {
    expect(isPairingCode(ID)).toBe(true);
    expect(isPairingCode(ID + 'A')).toBe(false);
    expect(isPairingCode(undefined)).toBe(false);
  });

  it('validates bodies', () => {
    expect(isPostOfferBody({ agentDid: DID, pairingCode: ID })).toBe(true);
    expect(isPostOfferBody({ agentDid: DID, pairingCode: 'x' })).toBe(false);
    expect(isPostResponseBody({ jws: 'a.b.c' })).toBe(true);
    expect(isPostResponseBody({ jws: '' })).toBe(false);
  });
});
