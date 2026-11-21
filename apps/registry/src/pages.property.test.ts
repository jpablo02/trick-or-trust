import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { escapeHtml, renderError, renderOffer, renderSignIn } from './pages.js';

// Feature: registry, Property 21: HTML output is escaped
// **Validates: Requirements 11.7, 12.10**

const SPECIAL = /[<>"'`]/;

const markup = fc.constantFrom(
  '<script>alert(1)</script>',
  '"><img src=x onerror=alert(1)>',
  "'><svg/onload=alert(1)>",
  '`${x}`',
  '</main><script src=//evil></script>',
  '&lt;b&gt;',
  '<',
  '>',
  '"',
  "'",
  '`',
);

const dynamicText = fc
  .array(fc.oneof(markup, fc.string({ maxLength: 12 }), fc.string({ unit: 'binary', maxLength: 12 })), {
    maxLength: 6,
  })
  .map((parts) => parts.join(''));

const count = (s: string, re: RegExp): number => (s.match(re) ?? []).length;

/** Counts of every character that could open or close markup. */
function specials(html: string): number[] {
  return [/</g, />/g, /"/g, /'/g, /`/g].map((re) => count(html, re));
}

describe('Property 21: HTML output is escaped', () => {
  it('escapeHtml output never contains a raw <, >, quote or backtick', () => {
    fc.assert(
      fc.property(dynamicText, (value) => {
        expect(escapeHtml(value)).not.toMatch(SPECIAL);
      }),
      { numRuns: 100 },
    );
  });

  it('the offer page adds no markup or quotes for any Verified_Name', async () => {
    const link = 'openid-credential-offer://?credential_offer_uri=https%3A%2F%2Fr.example%2Fo%2Fabc';
    const baseline = specials(await renderOffer({ name: 'x', link, remainingMs: 60_000 }));
    await fc.assert(
      fc.asyncProperty(dynamicText, async (name) => {
        const html = await renderOffer({ name, link, remainingMs: 60_000 });
        expect(specials(html)).toEqual(baseline);
        expect(html.toLowerCase()).not.toContain('<script');
        expect(html).toContain(`Welcome, ${escapeHtml(name)}!`);
      }),
      { numRuns: 100 },
    );
  });

  it('the offer page escapes any offer link in text and attributes', async () => {
    await fc.assert(
      fc.asyncProperty(dynamicText, async (suffix) => {
        const link = `openid-credential-offer://?x=${suffix}`;
        const html = await renderOffer({ name: 'x', link, remainingMs: 1000 });
        const escaped = escapeHtml(link);
        expect(html).toContain(`href="${escaped}"`);
        if (SPECIAL.test(suffix)) expect(html).not.toContain(link);
        expect(html.toLowerCase()).not.toContain('<script');
        // Only the page's own anchors carry the link, so the anchor count stays fixed.
        expect(count(html, /<a /g)).toBe(2);
      }),
      { numRuns: 100 },
    );
  });

  it('the error page adds no markup or quotes for any title or message', () => {
    const baseline = specials(renderError('x', 'y'));
    fc.assert(
      fc.property(dynamicText, dynamicText, (title, message) => {
        const html = renderError(title, message);
        expect(specials(html)).toEqual(baseline);
        expect(html.toLowerCase()).not.toContain('<script');
        expect(html).toContain(`<h1>${escapeHtml(title)}</h1>`);
        expect(html).toContain(`<p>${escapeHtml(message)}</p>`);
      }),
      { numRuns: 100 },
    );
  });

  it('the static sign-in page has no script tag', () => {
    expect(renderSignIn().toLowerCase()).not.toContain('<script');
  });
});
