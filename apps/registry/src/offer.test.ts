import { describe, expect, it } from 'vitest';
import { buildOffer, offerLink, parseOfferLink } from './offer.js';

describe('offer', () => {
  it('builds the expected offer object', () => {
    expect(buildOffer('https://r.example', 'abc')).toEqual({
      credential_issuer: 'https://r.example',
      credential_configuration_ids: ['PersonCredential'],
      grants: {
        'urn:ietf:params:oauth:grant-type:pre-authorized_code': { 'pre-authorized_code': 'abc' },
      },
    });
  });

  it('round-trips through the link', () => {
    const offer = buildOffer('https://r.example', 'a b&c');
    const link = offerLink(offer);
    expect(link.startsWith('openid-credential-offer://?credential_offer=')).toBe(true);
    expect(parseOfferLink(link)).toEqual({ ok: true, value: offer });
  });

  it('rejects malformed links', () => {
    for (const bad of ['', 'https://x', 'openid-credential-offer://?credential_offer=%E0%A4%A', 'openid-credential-offer://?credential_offer=%7B%7D']) {
      expect(parseOfferLink(bad).ok).toBe(false);
    }
  });
});
