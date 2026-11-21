import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildApprovalLink, parseApprovalLink } from './approval-link.js';

const ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'.split('');

const idArb = fc.array(fc.constantFrom(...ID_CHARS), { minLength: 43, maxLength: 43 }).map((c) => c.join(''));

const labelArb = fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/);
const hostArb = fc
  .array(labelArb, { minLength: 1, maxLength: 3 })
  .map((labels) => [...labels, 'example'].join('.'));
const portArb = fc.integer({ min: 1024, max: 65535 }).filter((p) => p !== 443);

const originArb = fc.oneof(
  hostArb.map((h) => `https://${h}`),
  fc.tuple(hostArb, portArb).map(([h, p]) => `https://${h}:${p}`),
  fc.constant('http://localhost'),
  portArb.map((p) => `http://localhost:${p}`),
);

const baseArb = fc.constantFrom('https://wallet.example', 'https://wallet.example/', 'https://wallet.example/app/');

// Anything that is not a valid id: wrong length, or at least one character outside the alphabet.
const badIdArb = fc.oneof(
  fc.string({ maxLength: 80 }).filter((s) => !ID_PATTERN.test(s) && s !== ''),
  fc.array(fc.constantFrom(...ID_CHARS), { minLength: 1, maxLength: 42 }).map((c) => c.join('')),
  fc.array(fc.constantFrom(...ID_CHARS), { minLength: 44, maxLength: 60 }).map((c) => c.join('')),
  idArb.chain((id) =>
    fc.tuple(fc.integer({ min: 0, max: 42 }), fc.constantFrom('=', '+', '/', ' ', '.', '%', '!')).map(
      ([i, ch]) => id.slice(0, i) + ch + id.slice(i + 1),
    ),
  ),
);

describe('approval link', () => {
  it('Feature: guard, Property 42: round trip returns the original relay and id', () => {
    // Feature: guard, Property 42
    // **Validates: Requirements 17.9**
    fc.assert(
      fc.property(baseArb, originArb, idArb, (base, relay, id) => {
        const link = buildApprovalLink(base, { relay, id });
        expect(parseApprovalLink(link)).toEqual({ ok: true, value: { relay, id } });
        // The location hash alone parses the same way.
        const hash = link.slice(link.indexOf('#'));
        expect(parseApprovalLink(hash)).toEqual({ ok: true, value: { relay, id } });
      }),
      { numRuns: 200 },
    );
  });

  it('Feature: guard, Property 42: an id outside ^[A-Za-z0-9_-]{43}$ is always rejected', () => {
    // Feature: guard, Property 42
    // **Validates: Requirements 17.9**
    fc.assert(
      fc.property(baseArb, originArb, badIdArb, (base, relay, id) => {
        fc.pre(!ID_PATTERN.test(id));
        const link = buildApprovalLink(base, { relay, id });
        const result = parseApprovalLink(link);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error).toBe('bad_id');
      }),
      { numRuns: 200 },
    );
  });
});
