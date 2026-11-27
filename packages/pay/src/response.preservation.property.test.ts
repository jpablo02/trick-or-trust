// Feature: live-run-findings, Property 7 (finding 5, preservation). Observation-first: these tests PASS on the unfixed
// code. They must keep passing after the fix. An unpaid body, a Gatekeeper rejection text and any paid body that fits in
// 2000 characters behave exactly as the original `sanitizeBody` (kept below as an oracle), never with the paid note.
// Requirement 3.5. Test 4.1 lives in response.property.test.ts and is not changed here.
import {
  createPersonPresentation,
  issuePersonCredential,
  signRevocationList,
} from '@trick-or-trust/seal';
import { hiddenEscape, isControlCodePoint, isHiddenCodePoint } from '@trick-or-trust/guard/wire';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createPayTool } from './pay-tool.js';
import { PERSON_FILE, serializePersonStore } from './person-store.js';
import { MAX_BODY_CHARS, sanitizeBody, TRUNCATION_MARKER, UNTRUSTED_BANNER } from './response.js';
import { NOW } from './testing/arbitraries.js';
import { makeKey } from './testing/credentials.js';
import { createWorld, SHOP, SHOP_URL, STORE } from './testing/world.js';
import type { PayError, PayOutput } from './index.js';

const RUNS = { numRuns: 100 };
const NOTE_WORDS = 'payment is already made';

// ---- The original sanitizeBody, copied from the unfixed code. Do not edit it: it is the oracle. ----
const MAX_DECODE_BYTES = 1024 * 1024;
const MAX_TYPE_LENGTH = 64;
const TEXT_TYPE = /^(?:text\/[a-z0-9.+_-]+|application\/(?:json|xml|javascript)|[a-z0-9.+_-]+\/[a-z0-9.+_-]+\+(?:json|xml))$/;
function mediaType(contentType: string | undefined): string {
  if (typeof contentType !== 'string') return '';
  const type = (contentType.split(';')[0] ?? '').trim().toLowerCase();
  return /^[a-z0-9.+_/-]{1,64}$/.test(type) ? type : '';
}
function visible(ch: string): string {
  if (ch === '\n' || ch === '\r' || ch === '\t') return ' ';
  if (isControlCodePoint(ch)) return '';
  if (isHiddenCodePoint(ch)) return hiddenEscape(ch);
  return ch;
}
function describeNonText(type: string, size: number, capped: boolean): string {
  const shown = type === '' ? 'unknown' : type.slice(0, MAX_TYPE_LENGTH);
  return `Not text: type ${shown}, ${size} bytes${capped ? ' or more' : ''}. Content not shown.`;
}
function oracle(input: { bytes: Uint8Array; contentType: string | undefined; capped?: boolean }): string {
  const bytes = input.bytes;
  const capped = input.capped === true;
  const type = mediaType(input.contentType);
  if (!TEXT_TYPE.test(type)) return UNTRUSTED_BANNER + describeNonText(type, bytes.length, capped);
  const decoded = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(0, MAX_DECODE_BYTES));
  const budget = 2000 - UNTRUSTED_BANNER.length;
  const pieces: string[] = [];
  let total = 0;
  for (const ch of decoded) {
    const piece = visible(ch);
    if (piece === '') continue;
    pieces.push(piece);
    total += piece.length;
  }
  const truncated = capped || bytes.length > MAX_DECODE_BYTES || total > budget;
  if (!truncated) return UNTRUSTED_BANNER + pieces.join('');
  let text = '';
  for (const piece of pieces) {
    if (text.length + piece.length > budget - TRUNCATION_MARKER.length) break;
    text += piece;
  }
  return UNTRUSTED_BANNER + text + TRUNCATION_MARKER;
}

// ---- Cheap generators: short pieces, repeated to a length. No large generated strings. ----
const tricky = fc.constantFrom('\u0000', '\n', '\r', '\t', '\u001b', '\u2028', '\u200B', '\u202E', '\u2066', '\uFEFF', '\u{E0041}', 'a', 'Z', ' ', '<', '🎃', 'é');
const unit = fc.array(tricky, { minLength: 1, maxLength: 20 }).map((parts) => parts.join(''));
/** Text of about `length` characters (code units), built by repeating a short unit. Escapes may make it longer. */
const repeated = (min: number, max: number) =>
  fc.tuple(unit, fc.integer({ min, max })).map(([u, n]) => u.repeat(Math.ceil(n / u.length)).slice(0, n));
/** Short enough that banner plus visible text always fits in 2000 (at most 150 chars, each at most 8 chars visible). */
const shortText = repeated(0, 150);
const anyLengthText = repeated(0, 5000);
const textType = fc.constantFrom('text/plain', 'text/html; charset=utf-8', 'application/json', 'application/xml', 'application/ld+json');
const nonTextType = fc.oneof(fc.constantFrom('image/png', 'application/octet-stream', 'application/pdf', 'video/mp4'), fc.constant(undefined));
const enc = (t: string) => new TextEncoder().encode(t);
const asPaid = (input: Parameters<typeof sanitizeBody>[0]) => ({ ...input, paid: true }) as Parameters<typeof sanitizeBody>[0];

describe('Feature: live-run-findings, Property 7: unpaid and rejected body limit', () => {
  it('an unpaid or rejected body (no paid option) equals the original, stays within 2000 and has no note', () => {
    fc.assert(
      fc.property(anyLengthText, fc.oneof(textType, nonTextType), fc.boolean(), (text, contentType, capped) => {
        const input = { bytes: enc(text), contentType, capped };
        const result = sanitizeBody(input);
        expect(result).toBe(oracle(input));
        expect(result.length).toBeLessThanOrEqual(MAX_BODY_CHARS);
        expect(result.startsWith(UNTRUSTED_BANNER)).toBe(true);
        expect(result).not.toContain(NOTE_WORDS);
      }),
      RUNS,
    );
  });

  it('a long unpaid body is cut at 2000 with the marker and no note', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2001, max: 20000 }), (n) => {
        const result = sanitizeBody({ bytes: enc('ab cd.'.repeat(Math.ceil(n / 6)).slice(0, n)), contentType: 'text/plain' });
        expect(result.length).toBe(MAX_BODY_CHARS);
        expect(result.endsWith(TRUNCATION_MARKER)).toBe(true);
        expect(result).not.toContain(NOTE_WORDS);
      }),
      RUNS,
    );
  });

  it('a settled paid body that fits in 2000 (banner included) equals the original, with no note', () => {
    fc.assert(
      fc.property(shortText, textType, (text, contentType) => {
        const input = { bytes: enc(text), contentType };
        const result = sanitizeBody(asPaid(input));
        expect(oracle(input).endsWith(TRUNCATION_MARKER)).toBe(false);
        expect(result).toBe(oracle(input));
        expect(result).not.toContain(NOTE_WORDS);
      }),
      RUNS,
    );
  });

  it('a body that is not text gives the same answer paid or unpaid, capped or not, with no note', () => {
    fc.assert(
      fc.property(shortText, nonTextType, fc.boolean(), (text, contentType, capped) => {
        const input = { bytes: enc(text), contentType, capped };
        expect(sanitizeBody(asPaid(input))).toBe(oracle(input));
        expect(sanitizeBody(input)).toBe(oracle(input));
      }),
      RUNS,
    );
  });
});

describe('Feature: live-run-findings, Property 7: pay-tool integration', () => {
  it('an unpaid body of 20000 characters stays at 2000 with no note', async () => {
    const world = await createWorld({ mandates: [{}], seller: { free: true, body: 'n'.repeat(20000) } });
    const out = await world.tool.pay(SHOP_URL);
    await world.tool.settled();
    expect(out).toMatchObject({ ok: true, paid: false, untrusted: true });
    const body = (out as { body: string }).body;
    expect(body.length).toBe(MAX_BODY_CHARS);
    expect(body.endsWith(TRUNCATION_MARKER)).toBe(true);
    expect(body).not.toContain(NOTE_WORDS);
  });

  it('a Gatekeeper rejection text of 20000 characters stays at 2000 with no note', async () => {
    const registry = await makeKey();
    const world = await createWorld({ mandates: [{}], answer: 'approve', env: { TTT_REGISTRY_DID: registry.did } });
    const person = await issuePersonCredential(
      { registryKey: registry.privateJwk, ownerDid: world.owner.did, claims: { name: 'Ada Lovelace' }, expiresAt: NOW + 86_400_000 },
      { clock: () => NOW - 5000 },
    );
    if (!person.ok) throw new Error('person not issued');
    const presented = await createPersonPresentation({ credential: person.value.credential });
    if (!presented.ok) throw new Error('person not presented');
    world.fs.seed(`${STORE}/${PERSON_FILE}`, serializePersonStore(presented.value.presentation));
    const list = await signRevocationList({ ownerKey: world.owner.privateJwk, ownerDid: world.owner.did, ids: [], version: 1 }, { clock: () => NOW });
    if (!list.ok) throw new Error('list not signed');
    world.fs.seed(`${STORE}/revocation-cache.json`, JSON.stringify({ v: 1, owners: { [world.owner.did]: list.value.jws } }));

    const header = `v=1; aud=${SHOP}; nonce=AAAAAAAAAAAAAAAAAAAAAA; exp=${Math.floor(NOW / 1000) + 120}`;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers);
      if (headers.has('ttt-chain')) {
        return new Response('r'.repeat(20000), {
          status: 402,
          headers: { 'content-type': 'text/plain', 'ttt-rejection': 'wrong_payer', 'ttt-challenge': header },
        });
      }
      const response = await world.seller.fetchImpl(input, init);
      if (response.status !== 402) return response;
      const withChallenge = new Headers(response.headers);
      withChallenge.set('ttt-challenge', header);
      return new Response(await response.arrayBuffer(), { status: 402, headers: withChallenge });
    }) as typeof fetch;

    const tool = createPayTool({ deps: world.deps, config: world.config, signer: world.signer, fetchImpl });
    const out: PayOutput = await tool.pay(SHOP_URL);
    await tool.settled();
    expect(out.ok).toBe(false);
    const error = out as PayError;
    expect(error.code).toBe('gatekeeper_rejected');
    const body = error.body ?? '';
    expect(body.length).toBe(MAX_BODY_CHARS);
    expect(body.endsWith(TRUNCATION_MARKER)).toBe(true);
    expect(body).not.toContain(NOTE_WORDS);
  });
});
