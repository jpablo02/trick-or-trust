import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { MAX_OFFER_LENGTH, OFFER_SCHEME, parseOffer, printOffer } from './offer';
import { offerArb } from '../testing/generators';

const RUNS = 100;

/** Strings that cannot be an offer: not JSON object text and not the offer scheme. */
const nonOfferArb = fc
  .string({ unit: 'binary', maxLength: 10_000 })
  .filter((s) => {
    const t = s.trim();
    return !t.startsWith('{') && !t.toLowerCase().startsWith(OFFER_SCHEME);
  });

describe('Feature: wallet, Property 7: Offer parse and print round-trip, and malformed input never throws', () => {
  /** **Validates: Requirements 5.5, 5.6** */
  it('parse(print(offer)) yields an equal offer, and printing is stable', () => {
    fc.assert(
      fc.property(offerArb, (offer) => {
        const link = printOffer(offer);
        expect(link.startsWith(`${OFFER_SCHEME}?credential_offer=`)).toBe(true);
        const first = parseOffer(link);
        expect(first.ok).toBe(true);
        if (!first.ok) return;
        expect(first.value).toEqual(offer);
        const again = parseOffer(printOffer(first.value));
        expect(again).toEqual(first);
        expect(printOffer(first.value)).toBe(link);
      }),
      { numRuns: RUNS },
    );
  });

  /** **Validates: Requirements 5.5, 16.5** */
  it('raw JSON offers parse to the same value as their link form', () => {
    fc.assert(
      fc.property(offerArb, (offer) => {
        expect(parseOffer(JSON.stringify(offer))).toEqual(parseOffer(printOffer(offer)));
      }),
      { numRuns: RUNS },
    );
  });

  /** **Validates: Requirements 5.7, 5.8, 16.5** */
  it('strings that are not offers are rejected and never throw', () => {
    fc.assert(
      fc.property(nonOfferArb, (input) => {
        const result = parseOffer(input);
        expect(result.ok).toBe(false);
      }),
      { numRuns: RUNS },
    );
  });

  /** **Validates: Requirements 5.7, 16.5** */
  it('arbitrary strings and truncated offer links never throw', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string({ unit: 'binary', maxLength: 10_000 }),
          fc.tuple(offerArb, fc.nat(400)).map(([o, cut]) => printOffer(o).slice(0, cut)),
          fc.tuple(offerArb, fc.nat(400)).map(([o, cut]) => JSON.stringify(o).slice(0, cut)),
        ),
        (input) => {
          const result = parseOffer(input);
          expect(typeof result.ok).toBe('boolean');
          if (!result.ok) expect(typeof result.error.code).toBe('string');
        },
      ),
      { numRuns: RUNS },
    );
  });

  /** **Validates: Requirements 5.7, 16.5** */
  it('input over 8,192 characters is rejected as too_long', () => {
    fc.assert(
      fc.property(offerArb, fc.integer({ min: 1, max: 1_800 }), (offer, extra) => {
        const padded = printOffer(offer) + 'a'.repeat(MAX_OFFER_LENGTH + extra);
        const result = parseOffer(padded);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('too_long');
      }),
      { numRuns: RUNS },
    );
  });

  /** **Validates: Requirements 5.6, 5.8** */
  it('offers without PersonCredential or a pre-authorized code are rejected', () => {
    fc.assert(
      fc.property(
        offerArb,
        fc.constantFrom('config', 'grant', 'code'),
        (offer, kind) => {
          const mutated: Record<string, unknown> = JSON.parse(JSON.stringify(offer));
          if (kind === 'config') mutated['credential_configuration_ids'] = ['Other'];
          else if (kind === 'grant') mutated['grants'] = {};
          else mutated['grants'] = { [Object.keys(offer.grants)[0] as string]: {} };
          expect(parseOffer(JSON.stringify(mutated)).ok).toBe(false);
          expect(parseOffer(`${OFFER_SCHEME}?credential_offer=${encodeURIComponent(JSON.stringify(mutated))}`).ok).toBe(false);
        },
      ),
      { numRuns: RUNS },
    );
  });
});
