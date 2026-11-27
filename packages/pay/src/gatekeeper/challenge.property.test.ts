import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkChallenge, MAX_CHALLENGE_HEADER_LENGTH, parseChallengeHeader } from './challenge.js';

const RUNS = { numRuns: 200 };
const nonce = fc.stringMatching(/^[A-Za-z0-9_-]{22}$/);
const origin = fc.domain().map((d) => `https://${d}`);
const exp = fc.integer({ min: 0, max: 99_999_999_999 });
const render = (aud: string, n: string, e: number): string => `v=1; aud=${aud}; nonce=${n}; exp=${e}`;

describe('Feature: gatekeeper, Property 14: Parsers are total (pay side)', () => {
  it('never throws and returns one of three kinds for any input', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string({ maxLength: 700 }), fc.anything()), (input) => {
        const r = parseChallengeHeader(input);
        expect(['none', 'invalid', 'challenge']).toContain(r.kind);
      }),
      RUNS,
    );
  });

  it('round-trips every well-formed header', () => {
    fc.assert(
      fc.property(origin, nonce, exp, (aud, n, e) => {
        const r = parseChallengeHeader(render(aud, n, e));
        expect(r).toEqual({ kind: 'challenge', challenge: { audience: aud, nonce: n, exp: e } });
      }),
      RUNS,
    );
  });

  it('rejects a header that is changed in any structural way', () => {
    fc.assert(
      fc.property(origin, nonce, exp, fc.string({ minLength: 1, maxLength: 5 }), (aud, n, e, junk) => {
        const good = render(aud, n, e);
        expect(parseChallengeHeader(`${good}; ${junk}`).kind).toBe('invalid');
        expect(parseChallengeHeader(`${good};`).kind).toBe('invalid');
        expect(parseChallengeHeader(good.replace('; ', ';')).kind).toBe('invalid');
        expect(parseChallengeHeader(`v=1; nonce=${n}; aud=${aud}; exp=${e}`).kind).toBe('invalid');
        expect(parseChallengeHeader(`v=2; aud=${aud}; nonce=${n}; exp=${e}`).kind).toBe('invalid');
        expect(parseChallengeHeader(render(aud, `${n}A`, e)).kind).toBe('invalid');
        expect(parseChallengeHeader(render(aud, n.slice(1), e)).kind).toBe('invalid');
      }),
      RUNS,
    );
  });

  it('rejects oversized headers and treats absence as none', () => {
    expect(parseChallengeHeader('a'.repeat(MAX_CHALLENGE_HEADER_LENGTH + 1)).kind).toBe('invalid');
    expect(parseChallengeHeader(null).kind).toBe('none');
    expect(parseChallengeHeader(undefined).kind).toBe('none');
    expect(parseChallengeHeader('').kind).toBe('none');
  });

  it('checkChallenge accepts only the right audience and an expiry in (now, now+300]', () => {
    fc.assert(
      fc.property(origin, origin, nonce, fc.integer({ min: 1, max: 2_000_000_000 }), fc.integer({ min: -400, max: 700 }), (aud, asked, n, now, delta) => {
        const result = checkChallenge({ audience: aud, nonce: n, exp: now + delta }, asked, now);
        const shouldPass = aud === asked && delta > 0 && delta <= 300;
        expect(result.ok).toBe(shouldPass);
        if (!result.ok) {
          expect(result.code).toBe(aud !== asked ? 'challenge_audience' : 'challenge_expired');
        }
      }),
      RUNS,
    );
  });

  it('checkChallenge refuses a malformed nonce', () => {
    const r = checkChallenge({ audience: 'https://a.test', nonce: 'short', exp: 110 }, 'https://a.test', 100);
    expect(r).toEqual({ ok: false, code: 'challenge_invalid' });
  });
});
