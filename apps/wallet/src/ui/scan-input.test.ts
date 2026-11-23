import { BIND_PAYLOAD_PREFIX, encodeBindPayload } from '@trick-or-trust/guard/wire';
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
