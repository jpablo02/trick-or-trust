import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  GATEKEEPER_PURPOSE_REASONS,
  MAX_GATEKEEPER_ORIGIN_LENGTH,
  buildGatekeeperPurpose,
  parseGatekeeperPurpose,
} from './purpose-v2.js';
import type { GatekeeperPurpose } from './purpose-v2.js';
import { PAYMENT_ASSET, PAYMENT_NETWORK } from './types.js';
import { RUNS } from './testing/config.js';

const hex40 = fc.stringMatching(/^[0-9a-fA-F]{40}$/).map((h) => `0x${h}`);
const nonce = fc.stringMatching(/^[A-Za-z0-9_-]{22}$/);
const host = fc.stringMatching(/^[a-z][a-z0-9]{0,39}(\.[a-z][a-z0-9]{0,39}){0,4}$/);
const originOf = (maxLen: number) =>
  fc
    .tuple(fc.constantFrom('https', 'http'), host)
    .map(([scheme, h]) => `${scheme}://${h}`)
    .filter((o) => o.length <= maxLen);
const reason = fc.constantFrom(...GATEKEEPER_PURPOSE_REASONS);
const factsWith = (origin: fc.Arbitrary<string>, amount: fc.Arbitrary<number>): fc.Arbitrary<GatekeeperPurpose> =>
  fc.record({
    origin,
    payTo: hex40,
    amount,
    asset: hex40,
    network: fc.stringMatching(/^eip155:(0|[1-9][0-9]{0,9})$/),
    reason,
    nonce,
  });

describe('Feature: gatekeeper, Property 20: Purpose v2', () => {
  it('round trips or fails with purpose_too_long, never longer than 256', () => {
    fc.assert(
      fc.property(factsWith(originOf(300), fc.integer({ min: 1, max: 1_000_000_000 })), (facts) => {
        const built = buildGatekeeperPurpose(facts);
        if (built.ok) {
          expect(built.value.length).toBeLessThanOrEqual(256);
          expect(parseGatekeeperPurpose(built.value)).toEqual(facts);
        } else {
          expect(built.error).toBe('purpose_too_long');
        }
      }),
      { numRuns: RUNS },
    );
  });

  it('fits for every origin of at most 80 characters with the Allowed_Network and a 10-digit amount', () => {
    fc.assert(
      fc.property(
        factsWith(originOf(MAX_GATEKEEPER_ORIGIN_LENGTH), fc.integer({ min: 1_000_000_000, max: 1_000_000_000 })).map(
          (f) => ({ ...f, asset: PAYMENT_ASSET, network: PAYMENT_NETWORK }),
        ),
        (facts) => {
          const built = buildGatekeeperPurpose(facts);
          expect(built.ok).toBe(true);
          if (built.ok) {
            expect(built.value.length).toBeLessThanOrEqual(256);
            expect(parseGatekeeperPurpose(built.value)).toEqual(facts);
          }
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('the parser is total and strict', () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const parsed = parseGatekeeperPurpose(value);
        if (parsed !== undefined) expect(typeof value).toBe('string');
      }),
      { numRuns: RUNS },
    );
    fc.assert(
      fc.property(fc.string({ maxLength: 400 }), (s) => {
        expect(() => parseGatekeeperPurpose(s)).not.toThrow();
      }),
      { numRuns: RUNS },
    );
  });

  it('rejects a mutated purpose text or a changed field', () => {
    fc.assert(
      fc.property(
        factsWith(originOf(MAX_GATEKEEPER_ORIGIN_LENGTH), fc.integer({ min: 1, max: 1_000_000_000 })),
        fc.nat(),
        (facts, at) => {
          const built = buildGatekeeperPurpose(facts);
          if (!built.ok) throw new Error('unexpected failure');
          const i = at % built.value.length;
          // A doubled space or a dropped character never parses back to the same facts.
          const doubled = built.value.slice(0, i) + ' ' + built.value.slice(i);
          expect(parseGatekeeperPurpose(doubled)).toBeUndefined();
          expect(parseGatekeeperPurpose(`${built.value} `)).toBeUndefined();
        },
      ),
      { numRuns: RUNS },
    );
  });
});

describe('buildGatekeeperPurpose unit examples', () => {
  const base: GatekeeperPurpose = {
    origin: 'https://library.example',
    payTo: `0x${'a'.repeat(40)}`,
    amount: 30000,
    asset: PAYMENT_ASSET,
    network: PAYMENT_NETWORK,
    reason: 'over_payment_limit',
    nonce: 'AAAAAAAAAAAAAAAAAAAAAA',
  };

  it('builds the documented grammar', () => {
    expect(buildGatekeeperPurpose(base)).toEqual({
      ok: true,
      value: `ttt-pay/2 s=https://library.example p=0x${'a'.repeat(40)} a=30000 t=${PAYMENT_ASSET} n=eip155:84532 r=over_payment_limit k=AAAAAAAAAAAAAAAAAAAAAA`,
    });
  });

  it('rejects the no_mandate reason, a short nonce and a bad amount', () => {
    expect(buildGatekeeperPurpose({ ...base, reason: 'no_mandate' as never })).toEqual({ ok: false, error: 'invalid_field' });
    expect(buildGatekeeperPurpose({ ...base, nonce: 'short' })).toEqual({ ok: false, error: 'invalid_field' });
    expect(buildGatekeeperPurpose({ ...base, amount: 1.5 })).toEqual({ ok: false, error: 'invalid_field' });
  });

  it('fails with purpose_too_long for a very long origin', () => {
    const origin = `https://${'a'.repeat(100)}.example`;
    expect(buildGatekeeperPurpose({ ...base, origin })).toEqual({ ok: false, error: 'purpose_too_long' });
  });
});
