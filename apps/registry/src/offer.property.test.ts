import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildOffer, offerLink, parseOfferLink } from './offer.js';

// Feature: registry, Property 4: Offer link round trip
// **Validates: Requirements 3.1, 3.5, 12.11**

const baseUrl = fc
  .record({
    scheme: fc.constantFrom('http', 'https'),
    host: fc.domain(),
    port: fc.option(fc.integer({ min: 1, max: 65535 }), { nil: undefined }),
    path: fc.array(fc.stringMatching(/^[a-z0-9-]{1,8}$/), { maxLength: 3 }),
  })
  .map(({ scheme, host, port, path }) =>
    `${scheme}://${host}${port === undefined ? '' : `:${port}`}${path.map((p) => `/${p}`).join('')}`,
  );

const code = fc.string({ minLength: 1, maxLength: 64 });

describe('Property 4: Offer link round trip', () => {
  it('parseOfferLink(offerLink(offer)) equals the original and the link has the OID4VCI scheme', () => {
    fc.assert(
      fc.property(baseUrl, code, (url, c) => {
        const offer = buildOffer(url, c);
        const link = offerLink(offer);
        expect(link.startsWith('openid-credential-offer://')).toBe(true);
        const parsed = parseOfferLink(link);
        expect(parsed.ok).toBe(true);
        if (parsed.ok) expect(parsed.value).toEqual(offer);
      }),
      { numRuns: 200 },
    );
  });
});
