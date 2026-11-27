import { BIND_PAYLOAD_PREFIX, MANDATE_PAYLOAD_PREFIX, decodeBindPayload, encodeBindPayload, encodeMandatePayload } from '@trick-or-trust/guard/wire';
import { jwkToDid } from '@trick-or-trust/seal';
import type { PublicJwk } from '@trick-or-trust/seal';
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

describe('classifyScanned', () => {
  it('classifies a valid Bind_Text as bind', () => {
    expect(classifyScanned(goodText)).toEqual({ kind: 'bind', text: goodText });
  });

  it('trims surrounding whitespace and returns the trimmed text', () => {
    expect(classifyScanned(`  \n${goodText}\t `)).toEqual({ kind: 'bind', text: goodText });
  });

  it('classifies a prefixed but broken Bind_Text as bind_invalid', () => {
    expect(classifyScanned(BIND_PAYLOAD_PREFIX)).toEqual({ kind: 'bind_invalid' });
    expect(classifyScanned(goodText.replace(/&id=[^&]*/, ''))).toEqual({ kind: 'bind_invalid' });
    expect(classifyScanned(encodeBindPayload({ did: 'did:jwk:nope', relay: RELAY, id: OFFER_ID }))).toEqual({
      kind: 'bind_invalid',
    });
  });

  it('classifies anything else as offer', () => {
    for (const raw of ['', '   ', 'https://relay.example/offers/abc', 'openid-credential-offer://?x=1', 'hello']) {
      expect(classifyScanned(raw)).toEqual({ kind: 'offer' });
    }
  });

  it('does not treat a Bind_Text with leading junk as a bind', () => {
    expect(classifyScanned(`x${goodText}`)).toEqual({ kind: 'offer' });
  });
});

describe('classifyScanned, mandate texts', () => {
  const PAYER = '0x' + 'ab'.repeat(20);
  const mandateText = (): string => {
    const did = decodeBindPayload(goodText);
    if (!did.ok) throw new Error('did');
    return encodeMandatePayload({ did: did.value.did, relay: RELAY, id: OFFER_ID, payer: PAYER });
  };
  it('classifies a valid Mandate_Text as mandate, trimmed', () => {
    const text = mandateText();
    expect(classifyScanned(text)).toEqual({ kind: 'mandate', text });
    expect(classifyScanned(` \n${text}\t `)).toEqual({ kind: 'mandate', text });
  });
  it('classifies a prefixed but broken Mandate_Text as mandate_invalid', () => {
    expect(classifyScanned(MANDATE_PAYLOAD_PREFIX)).toEqual({ kind: 'mandate_invalid' });
    expect(classifyScanned(mandateText().replace(/&payer=[^&]*/, ''))).toEqual({ kind: 'mandate_invalid' });
    expect(classifyScanned(mandateText().replace(/payer=0x/, 'payer=0y'))).toEqual({ kind: 'mandate_invalid' });
  });
  it('keeps a Bind_Text a bind and does not read a Mandate_Text as a bind', () => {
    expect(classifyScanned(goodText).kind).toBe('bind');
    expect(classifyScanned(mandateText()).kind).not.toBe('bind');
    expect(classifyScanned(`x${mandateText()}`)).toEqual({ kind: 'offer' });
  });
});
