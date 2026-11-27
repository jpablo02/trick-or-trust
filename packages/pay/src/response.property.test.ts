import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_BODY_CHARS, PAID_CUT_NOTE, sanitizeBody, TRUNCATION_MARKER, UNTRUSTED_BANNER } from './response.js';

const RUNS = { numRuns: 300 };
const HIDDEN_OR_CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

const textType = fc.constantFrom('text/plain', 'text/html; charset=utf-8', 'application/json', 'application/xml', 'application/ld+json');
const anyType = fc.oneof(textType, fc.string(), fc.constantFrom('image/png', 'application/octet-stream', 'application/pdf', 'video/mp4'), fc.constant(undefined));
const tricky = fc.constantFrom(
  '\u0000', '\u0007', '\n', '\r', '\t', '\u001b', '\u007f', '\u0085', '\u2028', '\u2029',
  '\u200B', '\u200E', '\u202A', '\u202E', '\u2066', '\u2069', '\uFEFF', '\u00AD', '\u{E0001}', '\u{E0041}',
  'a', 'Z', ' ', '<', '>', '🎃', 'é',
);
const trickyText = fc.array(tricky, { maxLength: 4000 }).map((parts) => parts.join(''));
const encoded = fc.oneof(
  fc.uint8Array({ maxLength: 6000 }),
  trickyText.map((t) => new TextEncoder().encode(t)),
  fc.string({ unit: 'binary', maxLength: 3000 }).map((t) => new TextEncoder().encode(t)),
);

describe('Feature: agent-payments, Property 21: untrusted body', () => {
  it('is at most the bound, always starts with the banner, and holds no control or hidden character', () => {
    fc.assert(
      fc.property(encoded, anyType, fc.boolean(), (bytes, contentType, capped) => {
        const result = sanitizeBody({ bytes, contentType, capped });
        expect(result.startsWith(UNTRUSTED_BANNER)).toBe(true);
        expect(result.length).toBeLessThanOrEqual(MAX_BODY_CHARS);
        expect(HIDDEN_OR_CONTROL.test(result.slice(UNTRUSTED_BANNER.length))).toBe(false);
      }),
      { numRuns: 500 },
    );
  });

  it('shows no content for a body that is not text', () => {
    const marker = 'SECRET-PAYLOAD-MARKER';
    fc.assert(
      fc.property(fc.constantFrom('image/png', 'application/octet-stream', 'application/pdf', 'video/mp4', 'multipart/form-data'), fc.boolean(), (contentType, capped) => {
        const result = sanitizeBody({ bytes: new TextEncoder().encode(marker), contentType, capped });
        expect(result).not.toContain(marker);
        expect(result).toContain(`type ${contentType}`);
        expect(result).toContain(`${marker.length} bytes`);
      }),
      RUNS,
    );
  });

  it('keeps short printable text exactly, and marks a cut when the text is long', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[ -~]{0,200}$/), (text) => {
        expect(sanitizeBody({ bytes: new TextEncoder().encode(text), contentType: 'text/plain' })).toBe(UNTRUSTED_BANNER + text);
      }),
      RUNS,
    );
    fc.assert(
      fc.property(fc.stringMatching(/^[ -~]{2000,4000}$/), (text) => {
        const result = sanitizeBody({ bytes: new TextEncoder().encode(text), contentType: 'text/plain' });
        expect(result.endsWith(TRUNCATION_MARKER)).toBe(true);
        expect(result.length).toBeLessThanOrEqual(MAX_BODY_CHARS);
      }),
      RUNS,
    );
  });

  it('escapes every hidden character it meets, in upper-case hex', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom('\u200B', '\u202E', '\uFEFF', '\u2066', '\u{E0041}'), { minLength: 1, maxLength: 50 }), (chars) => {
        const result = sanitizeBody({ bytes: new TextEncoder().encode(chars.join('')), contentType: 'text/plain' });
        const body = result.slice(UNTRUSTED_BANNER.length);
        expect(body).toBe(chars.map((c) => `<U+${(c.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, '0')}>`).join(''));
      }),
      RUNS,
    );
  });

  it('never throws on any bytes or content type', () => {
    fc.assert(
      fc.property(fc.anything(), fc.anything(), (bytes, contentType) => {
        const result = sanitizeBody({ bytes: bytes as Uint8Array, contentType: contentType as string });
        expect(result.startsWith(UNTRUSTED_BANNER)).toBe(true);
      }),
      RUNS,
    );
  });
});

// Feature: live-run-findings, Property 6 (finding 5). Bug condition exploration: a settled paid body gets the 16000
// limit and a note that the payment is already made. EXPECTED TO FAIL on unfixed code (limit is 2000, no `paid` option).
const PAID_LIMIT = 16000;
const PAID_NOTE_WORDS = 'payment is already made';
const sanitizePaid = (input: Parameters<typeof sanitizeBody>[0]): string => sanitizeBody({ ...input, paid: true } as Parameters<typeof sanitizeBody>[0]);
const paidAscii = (min: number, max: number) => fc.integer({ min, max }).map((n) => 'ab cd.'.repeat(Math.ceil(n / 6)).slice(0, n));
describe('Feature: live-run-findings, Property 6: paid body limit, banner and note', () => {
  it('a settled paid body over the limit stays within 16000 including banner, marker and note, and says the payment is made', () => {
    fc.assert(
      fc.property(
        fc.oneof(paidAscii(PAID_LIMIT - UNTRUSTED_BANNER.length + 1, 20000), trickyText.map((t) => t + 'a'.repeat(PAID_LIMIT)),
        ),
        (text) => {
          const bytes = new TextEncoder().encode(text);
          const result = sanitizePaid({ bytes, contentType: 'text/plain' });
          expect(result.startsWith(UNTRUSTED_BANNER)).toBe(true);
          expect(result.length).toBeLessThanOrEqual(PAID_LIMIT);
          expect(result).toContain(PAID_NOTE_WORDS);
          // The fixed note starts with a newline of its own; check only the seller text before it.
          const sellerPart = result.slice(UNTRUSTED_BANNER.length, result.length - PAID_CUT_NOTE.length);
          expect(result.endsWith(PAID_CUT_NOTE)).toBe(true);
          expect(HIDDEN_OR_CONTROL.test(sellerPart)).toBe(false);
          expect(sellerPart).not.toMatch(/<(?:U\+[0-9A-F]{0,5})?$/);
        },
      ),
      { numRuns: 50, endOnFailure: true },
    );
  });
  it('a settled paid body that fits (banner included) is returned whole with no note', () => {
    fc.assert(
      fc.property(paidAscii(0, PAID_LIMIT - UNTRUSTED_BANNER.length), (text) => {
        const result = sanitizePaid({ bytes: new TextEncoder().encode(text), contentType: 'text/plain' });
        expect(result).toBe(UNTRUSTED_BANNER + text);
        expect(result).not.toContain(PAID_NOTE_WORDS);
      }),
      { numRuns: 100 },
    );
  });
  it('a paid body between 2001 and the fitting size is returned whole (6000 characters)', () => {
    const text = 'x'.repeat(6000);
    expect(sanitizePaid({ bytes: new TextEncoder().encode(text), contentType: 'text/plain' })).toBe(UNTRUSTED_BANNER + text);
  });
});

// Feature: live-run-findings, Property 6, integration through the pay tool with a fake x402 seller.
describe('Feature: live-run-findings, Property 6: paid pay-tool result', () => {
  it('returns a 6000 character paid body whole and cuts a 20000 character one within 16000 with the note', async () => {
    const { createWorld } = await import('./testing/world.js');
    const whole = await createWorld({ mandates: [{}], seller: { body: 'n'.repeat(6000) } });
    const full = await whole.tool.pay((await import('./testing/world.js')).SHOP_URL);
    await whole.tool.settled();
    expect(full).toMatchObject({ ok: true, paid: true });
    expect((full as { body: string }).body).toBe(UNTRUSTED_BANNER + 'n'.repeat(6000));

    const long = await createWorld({ mandates: [{}], seller: { body: 'n'.repeat(20000) } });
    const cut = await long.tool.pay((await import('./testing/world.js')).SHOP_URL);
    await long.tool.settled();
    const body = (cut as { body: string }).body;
    expect(body.length).toBeLessThanOrEqual(PAID_LIMIT);
    expect(body).toContain(PAID_NOTE_WORDS);
  });
});
