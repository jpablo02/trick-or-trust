// Feature: guard, Property 18: Responses for another challenge are denied
// Validates: Requirements 7.3, 20.5
import type { Challenge } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { denyReason } from '../core/deny.js';
import { CHAOS_BOT_TOKEN, runGuardWithChaos } from '../testing/chaos-run.js';
import type { ChaosAnswer } from '../testing/relay-chaos.js';

/** Answers that make the Guard keep polling (no usable response yet). */
const arbNoise: fc.Arbitrary<ChaosAnswer> = fc.oneof(
  fc.constant<ChaosAnswer>({ kind: 'drop' }),
  fc.constantFrom(429, 500, 503).map<ChaosAnswer>((status) => ({ kind: 'raw', status, body: '', delayMs: 0 })),
);

/** Which of nonce, audience and purpose differ: every non-empty combination. */
const arbDiffers = fc.record(
  { nonce: fc.boolean(), audience: fc.boolean(), purpose: fc.boolean() },
  { requiredKeys: ['nonce', 'audience', 'purpose'] },
).filter((d) => d.nonce || d.audience || d.purpose);

const arbSuffix = fc.stringMatching(/^[A-Za-z0-9_-]{1,20}$/);

/** The Owner_Key signs a Challenge that differs from the posted one in the chosen fields. */
const arbCase = fc.record({
  noise: fc.array(arbNoise, { maxLength: 3 }),
  differs: arbDiffers,
  suffix: arbSuffix,
  delayMs: fc.integer({ min: 0, max: 5000 }),
});

describe('Property 18: responses for another challenge are denied', () => {
  it('exits 2 when the Owner_Key signed a Challenge that differs in nonce, audience or purpose', async () => {
    await fc.assert(
      fc.asyncProperty(arbCase, async ({ noise, differs, suffix, delayMs }) => {
        const otherChallenge = (posted: Challenge): Challenge => ({
          ...posted,
          nonce: differs.nonce ? `${posted.nonce}.${suffix}` : posted.nonce,
          audience: differs.audience ? `${posted.audience}.${suffix}` : posted.audience,
          purpose: differs.purpose ? `${posted.purpose}.${suffix}` : posted.purpose,
        });
        const run = await runGuardWithChaos({
          script: [...noise, { kind: 'signed', signer: 'owner', target: 'other', delayMs }],
          otherChallenge,
        });
        // The signed Challenge really differs from the posted one.
        expect(run.posted).toBeDefined();
        expect(otherChallenge(run.posted as Challenge)).not.toEqual(run.posted);

        expect(run.exitCode).toBe(2);
        expect(run.stdout).toEqual([]);
        expect(run.stderr).toEqual([`${denyReason('response_mismatch')}\n`]);
        expect(run.log).toHaveLength(1);
        expect(run.log[0]).toMatchObject({ decision: 'deny' });
        expect(run.stderr.join('') + JSON.stringify(run.log)).not.toContain(CHAOS_BOT_TOKEN);
      }),
      { numRuns: 100 },
    );
  }, 120_000);
});
