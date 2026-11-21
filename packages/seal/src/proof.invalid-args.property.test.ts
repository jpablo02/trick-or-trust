import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { signProofJwt } from './proof.js';
import { arbKeyPair, initKeyPool } from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';

const VALID_NOW = 1_800_000_000_000;

/** A string that is not a valid audience/nonce: non-string, missing, empty or over 256 chars. */
const arbBadText: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.constant(''),
  fc.integer(),
  fc.boolean(),
  fc.array(fc.string(), { maxLength: 3 }),
  fc.object({ maxDepth: 1 }),
  fc.integer({ min: 257, max: 2000 }).map((n) => 'a'.repeat(n)),
);

const arbGoodText = fc.string({ minLength: 1, maxLength: 256 });

/** A clock value that is not a non-negative safe integer. */
const arbBadInstant: fc.Arbitrary<unknown> = fc.oneof(
  fc.integer({ min: Number.MIN_SAFE_INTEGER, max: -1 }),
  fc.double({ noInteger: true, noNaN: true, noDefaultInfinity: true }).filter((n) => !Number.isInteger(n)),
  fc.constantFrom(Number.NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, 2 ** 60, -0.5),
  fc.constantFrom('1700000000000', null, undefined, {}, true),
);

describe('Feature: seal-signer-callback, Property 11: Invalid proof arguments are rejected before signing', () => {
  beforeAll(async () => {
    await initKeyPool();
  });

  it('**Validates: Requirements 6.6** rejects bad audience or nonce without calling sign', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbKeyPair,
        arbBadText,
        arbGoodText,
        fc.constantFrom('audience', 'nonce', 'both'),
        fc.boolean(),
        async (pair, bad, good, which, omit) => {
          let calls = 0;
          const signer = {
            publicJwk: pair.publicJwk,
            sign: async (): Promise<string> => {
              calls += 1;
              return '';
            },
          };
          const args: Record<string, unknown> = { signer, audience: good, nonce: good };
          if (which !== 'nonce') args.audience = bad;
          if (which !== 'audience') args.nonce = bad;
          if (omit && bad === undefined) {
            if (which !== 'nonce') delete args.audience;
            if (which !== 'audience') delete args.nonce;
          }
          const result = await signProofJwt(args as never, { clock: () => VALID_NOW });
          expect(result).toEqual({ ok: false, reason: 'invalid_input' });
          expect(calls).toBe(0);
          expect(result).not.toHaveProperty('value');
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('**Validates: Requirements 6.7** rejects a clock that is not a non-negative safe integer without calling sign', async () => {
    await fc.assert(
      fc.asyncProperty(arbKeyPair, arbGoodText, arbGoodText, arbBadInstant, async (pair, audience, nonce, badNow) => {
        let calls = 0;
        const signer = {
          publicJwk: pair.publicJwk,
          sign: async (): Promise<string> => {
            calls += 1;
            return '';
          },
        };
        const result = await signProofJwt({ signer, audience, nonce }, { clock: () => badNow as number });
        expect(result).toEqual({ ok: false, reason: 'invalid_input' });
        expect(calls).toBe(0);
        expect(result).not.toHaveProperty('value');
      }),
      { numRuns: RUNS },
    );
  });
});
