import { jwkToDid } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import {
  CONNECT_PAYLOAD_PREFIX,
  MAX_CONNECT_PAYLOAD_LENGTH,
  decodeConnectPayload,
  encodeConnectPayload,
  type ConnectPayload,
} from './connect-payload.js';

const didResult = jwkToDid({ kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'B'.repeat(43) });
if (!didResult.ok) throw new Error('test setup');

const VALUE: ConnectPayload = {
  did: didResult.value,
  relay: 'https://relay.example.com',
  bindingId: 'A'.repeat(43),
  mandateId: 'B'.repeat(43),
  payer: '0x' + 'a'.repeat(40),
  counterparty: 'https://shop.example',
  maxPerPayment: '20000',
  maxPerDay: '100000',
  days: '90',
};
const GOOD = encodeConnectPayload(VALUE);

function without(name: string): string {
  const params = new URLSearchParams(GOOD.slice(CONNECT_PAYLOAD_PREFIX.length));
  params.delete(name);
  return CONNECT_PAYLOAD_PREFIX + params.toString();
}
function withField(name: string, value: string): string {
  const params = new URLSearchParams(GOOD.slice(CONNECT_PAYLOAD_PREFIX.length));
  params.set(name, value);
  return CONNECT_PAYLOAD_PREFIX + params.toString();
}

describe('connect payload', () => {
  it('round-trips in both directions', () => {
    expect(GOOD.startsWith('trickortrust://connect?v=1&')).toBe(true);
    const decoded = decodeConnectPayload(GOOD);
    expect(decoded).toEqual({ ok: true, value: VALUE });
    if (decoded.ok) expect(encodeConnectPayload(decoded.value)).toBe(GOOD);
  });

  it('ignores unknown fields', () => {
    expect(decodeConnectPayload(GOOD + '&push=abc&x=1')).toEqual({ ok: true, value: VALUE });
  });

  it('rejects wrong v, missing, repeated and malformed fields', () => {
    expect(decodeConnectPayload(withField('v', '2'))).toEqual({ ok: false, error: 'unparsable' });
    for (const name of ['v', 'did', 'relay', 'bid', 'mid', 'payer', 'cp', 'maxpp', 'maxpd', 'days']) {
      expect(decodeConnectPayload(without(name))).toEqual({ ok: false, error: 'missing_field' });
    }
    expect(decodeConnectPayload(GOOD + '&days=5')).toEqual({ ok: false, error: 'duplicate_field' });
    expect(decodeConnectPayload(withField('did', 'did:jwk:nope'))).toEqual({ ok: false, error: 'bad_did' });
    expect(decodeConnectPayload(withField('relay', 'http://evil.example'))).toEqual({
      ok: false,
      error: 'bad_relay',
    });
    expect(decodeConnectPayload(withField('bid', 'short'))).toEqual({ ok: false, error: 'bad_id' });
    expect(decodeConnectPayload(withField('mid', 'short'))).toEqual({ ok: false, error: 'bad_id' });
    expect(decodeConnectPayload(withField('payer', '0x12'))).toEqual({ ok: false, error: 'bad_payer' });
    expect(decodeConnectPayload(withField('cp', 'https://Shop.Example/x'))).toEqual({
      ok: false,
      error: 'bad_counterparty',
    });
    expect(decodeConnectPayload(withField('maxpp', '1.5'))).toEqual({ ok: false, error: 'bad_amount' });
    expect(decodeConnectPayload(withField('maxpd', '007'))).toEqual({ ok: false, error: 'bad_amount' });
    expect(decodeConnectPayload(withField('days', '-1'))).toEqual({ ok: false, error: 'bad_days' });
  });

  it('rejects over-long text and never throws on odd input', () => {
    expect(decodeConnectPayload(GOOD + 'x'.repeat(MAX_CONNECT_PAYLOAD_LENGTH))).toEqual({
      ok: false,
      error: 'too_long',
    });
    for (const input of [undefined, null, 42, {}, '', 'hello', 'trickortrust://connect?%']) {
      expect(decodeConnectPayload(input).ok).toBe(false);
    }
  });
});
