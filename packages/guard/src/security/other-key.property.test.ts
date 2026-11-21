// Feature: guard, Property 14: A signature from any key other than the Owner_Key is denied
// Validates: Requirements 7.2, 12.2, 12.8, 20.1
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

/** The signature over the posted Challenge comes from the attacker's key, never the Owner_Key. */
const arbOtherKeyAnswer: fc.Arbitrary<ChaosAnswer> = fc
  .integer({ min: 0, max: 5000 })
  .map((delayMs) => ({ kind: 'signed', signer: 'attacker', target: 'posted', delayMs }));

describe('Property 14: a signature from any key other than the Owner_Key is denied', () => {
  it('exits 2 with signature_mismatch, whatever happens before the response arrives', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(arbNoise, { maxLength: 3 }),
        arbOtherKeyAnswer,
        async (noise, answer) => {
          const run = await runGuardWithChaos({ script: [...noise, answer] });
          expect(run.exitCode).toBe(2);
          expect(run.stdout).toEqual([]);
          expect(run.stderr).toEqual([`${denyReason('signature_mismatch')}\n`]);
          expect(run.log).toHaveLength(1);
          expect(run.log[0]).toMatchObject({ decision: 'deny' });
          expect(run.stderr.join('') + JSON.stringify(run.log)).not.toContain(CHAOS_BOT_TOKEN);
          // The attacker key really differs from the Owner_Key.
          expect(run.keys.attacker.publicJwk).not.toEqual(run.keys.owner.publicJwk);
        },
      ),
      { numRuns: 100 },
    );
  }, 120_000);

  it('a rejected response is final: the Guard does not poll again', async () => {
    const run = await runGuardWithChaos({
      script: [
        { kind: 'signed', signer: 'attacker', target: 'posted', delayMs: 0 },
        { kind: 'signed', signer: 'owner', target: 'posted', delayMs: 0 },
      ],
    });
    expect(run.exitCode).toBe(2);
    expect(run.requests.filter((r) => r.url.endsWith('/response'))).toHaveLength(1);
  });
});
