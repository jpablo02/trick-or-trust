import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkOfferIssuer, parseOffer, printOffer } from './offer.js';

const offer = {
  credential_issuer: 'https://registry.example',
  credential_configuration_ids: ['PersonCredential'],
  grants: { 'urn:ietf:params:oauth:grant-type:pre-authorized_code': { 'pre-authorized_code': 'abc' } },
};

describe('offer smoke', () => {
  it('round-trips a link and accepts raw JSON', () => {
    const a = parseOffer(JSON.stringify(offer));
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    const link = printOffer(a.value);
    expect(link.startsWith('openid-credential-offer://?credential_offer=')).toBe(true);
    expect(parseOffer(link)).toEqual(a);
  });

  it('rejects oversized, malformed and wrong-config input without throwing', () => {
    expect(parseOffer('x'.repeat(8193))).toEqual({ ok: false, error: { code: 'too_long' } });
    expect(parseOffer('{nope').ok).toBe(false);
    expect(parseOffer(JSON.stringify({ ...offer, credential_configuration_ids: ['Other'] })).ok).toBe(false);
    expect(parseOffer(JSON.stringify({ ...offer, grants: {} })).ok).toBe(false);
  });

  it('rejects an issuer outside the Configured_Hosts', () => {
    const a = parseOffer(JSON.stringify(offer));
    if (!a.ok) throw new Error('unexpected');
    expect(checkOfferIssuer(a.value, new Set(['https://registry.example'])).ok).toBe(true);
    expect(checkOfferIssuer(a.value, new Set(['https://other.example']))).toEqual({
      ok: false,
      error: { code: 'issuer_not_allowed', issuer: 'https://registry.example' },
    });
  });
});

const PRE = 'urn:ietf:params:oauth:grant-type:pre-authorized_code';

describe('offer unit tests (Requirements 5.7, 5.8, 5.9)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('accepts a valid offer as a link and as raw JSON', () => {
    const expected = {
      ok: true,
      value: {
        credential_issuer: 'https://registry.example',
        credential_configuration_ids: ['PersonCredential'],
        grants: { [PRE]: { 'pre-authorized_code': 'abc' } },
      },
    };
    expect(parseOffer(JSON.stringify(offer))).toEqual(expected);
    const link = `openid-credential-offer://?credential_offer=${encodeURIComponent(JSON.stringify(offer))}`;
    expect(parseOffer(link)).toEqual(expected);
  });

  it('rejects an offer without a pre-authorized_code', () => {
    expect(parseOffer(JSON.stringify({ ...offer, grants: { [PRE]: {} } }))).toEqual({
      ok: false,
      error: { code: 'unsupported_grant' },
    });
    expect(parseOffer(JSON.stringify({ ...offer, grants: { [PRE]: { 'pre-authorized_code': '' } } })).ok).toBe(false);
    expect(parseOffer(JSON.stringify({ ...offer, grants: undefined }))).toEqual({
      ok: false,
      error: { code: 'unsupported_grant' },
    });
  });

  it('rejects a configuration id other than PersonCredential', () => {
    expect(parseOffer(JSON.stringify({ ...offer, credential_configuration_ids: ['Other'] }))).toEqual({
      ok: false,
      error: { code: 'unsupported_configuration' },
    });
    expect(
      parseOffer(JSON.stringify({ ...offer, credential_configuration_ids: ['PersonCredential', 'Other'] })).ok,
    ).toBe(false);
  });

  it('rejects input over 8,192 characters before parsing and accepts exactly 8,192 up to the parser', () => {
    const padded = JSON.stringify({ ...offer, pad: 'x'.repeat(9000) });
    expect(parseOffer(padded)).toEqual({ ok: false, error: { code: 'too_long' } });
    const atLimit = JSON.stringify(offer).padEnd(8192, ' ');
    expect(atLimit.length).toBe(8192);
    expect(parseOffer(atLimit).ok).toBe(true);
  });

  it('rejects a foreign issuer with its origin and makes no network request', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const foreign = parseOffer(JSON.stringify({ ...offer, credential_issuer: 'https://evil.example/path?q=1' }));
    if (!foreign.ok) throw new Error('unexpected');
    expect(checkOfferIssuer(foreign.value, new Set(['https://registry.example']))).toEqual({
      ok: false,
      error: { code: 'issuer_not_allowed', issuer: 'https://evil.example' },
    });
    const garbage = parseOffer(JSON.stringify({ ...offer, credential_issuer: 'not a url' }));
    if (!garbage.ok) throw new Error('unexpected');
    expect(checkOfferIssuer(garbage.value, new Set(['https://registry.example'])).ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
