import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_BODY_CHARS, sanitizeBody, TRUNCATION_MARKER, UNTRUSTED_BANNER } from './response.js';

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
