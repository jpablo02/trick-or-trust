import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MAX_APPROVAL_BYTES,
  MAX_CHAIN_BYTES,
  encodeApprovalChallenge,
  parseApprovalHeader,
  parseChainHeader,
} from './message.js';
import { readPayloadFacts } from './payload.js';

const RUNS = { numRuns: 200 };

const tokenArb = fc.stringMatching(/^[A-Za-z0-9\-_.~]{1,200}$/);
const nonceArb = fc.stringMatching(/^[A-Za-z0-9_-]{22}$/);
const jwsArb = fc
  .tuple(
    fc.stringMatching(/^[A-Za-z0-9_-]{1,60}$/),
    fc.stringMatching(/^[A-Za-z0-9_-]{1,60}$/),
    fc.stringMatching(/^[A-Za-z0-9_-]{1,60}$/),
  )
  .map((p) => p.join('.'));

// Feature: gatekeeper, Property 14: Parsers are total
// **Validates: Requirements 5.2, 5.3, 5.4, 5.5, 6.4, 6.5**
describe('Feature: gatekeeper, Property 14: Parsers are total', () => {
  it('never throws on any value and returns a value or a rejection code', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.anything(), fc.string({ unit: 'binary' })), (input) => {
        const chain = parseChainHeader(input);
        const approval = parseApprovalHeader(input);
        const payload = readPayloadFacts(input);
        expect(typeof chain.ok).toBe('boolean');
        expect(typeof approval.ok).toBe('boolean');
        expect(typeof payload.ok).toBe('boolean');
        if (!chain.ok) expect(chain.code).toBe('bad_message');
        if (!approval.ok) expect(approval.code).toBe('bad_message');
        if (!payload.ok) expect(payload.code).toBe('payload_unreadable');
      }),
      RUNS,
    );
  });

  it('round trips a well-formed TTT-Chain', () => {
    fc.assert(
      fc.property(nonceArb, tokenArb, tokenArb, tokenArb, (nonce, person, binding, agent) => {
        const header = `v=1; nonce=${nonce}; person=${person}; binding=${binding}; agent=${agent}`;
        const r = parseChainHeader(header);
        expect(r).toEqual({ ok: true, value: { nonce, person, binding, agent } });
      }),
      RUNS,
    );
  });

  it('rejects a TTT-Chain over the size limit before parsing, and accepts one at the limit', () => {
    const base = 'v=1; nonce=AAAAAAAAAAAAAAAAAAAAAA; person=a; binding=b; agent=';
    const atLimit = base + 'x'.repeat(MAX_CHAIN_BYTES - base.length);
    expect(parseChainHeader(atLimit).ok).toBe(true);
    expect(parseChainHeader(atLimit + 'x').ok).toBe(false);
  });

  it('rejects a TTT-Chain with a missing, duplicated, reordered, unknown or mistyped field', () => {
    const n = 'AAAAAAAAAAAAAAAAAAAAAA';
    const bad = [
      `v=1; nonce=${n}; person=a; binding=b`,
      `v=1; nonce=${n}; person=a; binding=b; agent=c; agent=d`,
      `v=1; nonce=${n}; binding=b; person=a; agent=c`,
      `v=1; nonce=${n}; person=a; binding=b; agent=c; extra=d`,
      `v=2; nonce=${n}; person=a; binding=b; agent=c`,
      `v=1; nonce=${n}; person=a; binding=b; agent=c d`,
      `v=1;nonce=${n}; person=a; binding=b; agent=c`,
      `v=1; nonce=; person=a; binding=b; agent=c`,
      `v=1; nonce=${n}; person=; binding=b; agent=c`,
    ];
    for (const h of bad) expect(parseChainHeader(h).ok, h).toBe(false);
  });

  it('round trips a well-formed TTT-Approval', () => {
    fc.assert(
      fc.property(nonceArb, fc.string({ minLength: 1, maxLength: 80 }), fc.string({ minLength: 1, maxLength: 120 }), jwsArb, (nonce, audience, purpose, answer) => {
        const challenge = { nonce, audience, purpose };
        const header = `v=1; challenge=${encodeApprovalChallenge(challenge)}; answer=${answer}`;
        const r = parseApprovalHeader(header);
        expect(r).toEqual({ ok: true, value: { challenge, answer } });
      }),
      RUNS,
    );
  });

  it('rejects a TTT-Approval over the size limit and one carrying an expiry or extra key', () => {
    const answer = 'a.b.c';
    const c = { nonce: 'AAAAAAAAAAAAAAAAAAAAAA', audience: 'https://x.test', purpose: 'p' };
    const ok = `v=1; challenge=${encodeApprovalChallenge(c)}; answer=${answer}`;
    expect(parseApprovalHeader(ok).ok).toBe(true);
    const withExp = Buffer.from(JSON.stringify({ ...c, expiresAt: 1 }), 'utf8').toString('base64url');
    expect(parseApprovalHeader(`v=1; challenge=${withExp}; answer=${answer}`).ok).toBe(false);
    const missing = Buffer.from(JSON.stringify({ nonce: c.nonce, audience: c.audience }), 'utf8').toString('base64url');
    expect(parseApprovalHeader(`v=1; challenge=${missing}; answer=${answer}`).ok).toBe(false);
    const big = `v=1; challenge=${encodeApprovalChallenge(c)}; answer=a.b.${'c'.repeat(MAX_APPROVAL_BYTES)}`;
    expect(parseApprovalHeader(big).ok).toBe(false);
    expect(parseApprovalHeader(`v=1; challenge=${encodeApprovalChallenge(c)}; answer=notajws`).ok).toBe(false);
  });
});

describe('readPayloadFacts', () => {
  const hex = (n: number) => `0x${'a'.repeat(n)}`;
  const good = (over: Record<string, unknown> = {}) => ({
    signature: '0xabc',
    authorization: {
      from: hex(40),
      to: `0x${'B'.repeat(40)}`,
      value: '20000',
      validAfter: '0',
      validBefore: '1900000000',
      nonce: hex(64),
      ...over,
    },
  });

  it('reads payer, value and to from the exact payload', () => {
    expect(readPayloadFacts(good())).toEqual({
      ok: true,
      value: { payer: hex(40), value: '20000', to: `0x${'B'.repeat(40)}` },
    });
  });

  it('rejects a malformed from, to or value', () => {
    for (const over of [
      { from: hex(39) },
      { from: 'a'.repeat(42) },
      { to: `0x${'g'.repeat(40)}` },
      { value: '020' },
      { value: '1.5' },
      { value: 20000 },
      { value: '-1' },
      { nonce: '0x12' },
    ]) {
      expect(readPayloadFacts(good(over)).ok, JSON.stringify(over)).toBe(false);
    }
    expect(readPayloadFacts({ signature: '0x', authorization: null }).ok).toBe(false);
    expect(readPayloadFacts({ authorization: good().authorization }).ok).toBe(false);
  });

  it('does not read inherited properties', () => {
    const auth = Object.create(good().authorization) as object;
    expect(readPayloadFacts({ signature: '0x', authorization: auth }).ok).toBe(false);
  });
});
