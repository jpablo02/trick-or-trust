// Feature: guard, Property 19: A rejected response is final and leaves the nonce store unchanged
// Validates: Requirements 7.2, 11.8
import {
  createChallenge,
  InMemoryNonceStore,
  signChallenge,
  verifyChallengeResponse,
  type Challenge,
} from '@trick-or-trust/seal';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CHAOS_START_MS, runGuardWithChaos } from '../testing/chaos-run.js';
import { attackerKey, ownerKey } from '../testing/keys.js';
import { arbForgedJws, type ChaosAnswer } from '../testing/relay-chaos.js';

/** Answers that make the Guard keep polling (no deliverable response yet). */
const arbNoise: fc.Arbitrary<ChaosAnswer> = fc.oneof(
  fc.constant<ChaosAnswer>({ kind: 'drop' }),
  fc.constantFrom(429, 500, 503).map<ChaosAnswer>((status) => ({ kind: 'raw', status, body: '', delayMs: 0 })),
);

/** A 200 `{ jws }` that fails verification: forged text, wrong key, or a Challenge the Guard never posted. */
const arbInvalidAnswer: fc.Arbitrary<ChaosAnswer> = fc.oneof(
  arbForgedJws.map<ChaosAnswer>((jws) => ({ kind: 'forged', jws, delayMs: 0 })),
  fc
    .tuple(fc.constantFrom('owner', 'attacker') as fc.Arbitrary<'owner' | 'attacker'>, fc.constantFrom('posted', 'other') as fc.Arbitrary<'posted' | 'other'>)
    .filter(([signer, target]) => !(signer === 'owner' && target === 'posted'))
    .map<ChaosAnswer>(([signer, target]) => ({ kind: 'signed', signer, target, delayMs: 0 })),
);

const VALID: ChaosAnswer = { kind: 'signed', signer: 'owner', target: 'posted', delayMs: 0 };

const pollsOf = (requests: readonly { url: string }[]): number =>
  requests.filter((r) => r.url.endsWith('/response')).length;

describe('Property 19: a rejected response is final and leaves the nonce store unchanged', () => {
  it('exits 2 after the first invalid response and never polls again, even if a later answer is valid', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(arbNoise, { maxLength: 3 }),
        arbInvalidAnswer,
        fc.array(fc.oneof(arbInvalidAnswer, fc.constant(VALID)), { maxLength: 3 }),
        async (noise, invalid, later) => {
          const run = await runGuardWithChaos({ script: [...noise, invalid, VALID, ...later] });
          expect(run.exitCode).toBe(2);
          expect(run.stdout).toEqual([]);
          // Exactly one deliverable response was fetched: the invalid one.
          expect(pollsOf(run.requests)).toBe(noise.length + 1);
          expect(run.log).toHaveLength(1);
          expect(run.log[0]).toMatchObject({ decision: 'deny' });
        },
      ),
      { numRuns: 100 },
    );
  }, 120_000);

  it('a rejected response does not consume the Challenge nonce: the store is unchanged', async () => {
    const owner = await ownerKey();
    const attacker = await attackerKey();
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('wrong-key', 'other-challenge', 'forged') as fc.Arbitrary<'wrong-key' | 'other-challenge' | 'forged'>,
        arbForgedJws,
        async (kind, forged) => {
          const clock = (): number => CHAOS_START_MS;
          const created = createChallenge({ audience: owner.did, purpose: 'p', lifetimeSeconds: 60 }, { clock });
          if (!created.ok) throw new Error('challenge failed');
          const challenge: Challenge = created.value;
          const otherChallenge: Challenge = { ...challenge, nonce: `other-${challenge.nonce}` };
          const sign = async (key: typeof owner, target: Challenge): Promise<string> => {
            const s = await signChallenge({ ownerKey: key.signer, challenge: target });
            if (!s.ok) throw new Error('sign failed');
            return s.value.jws;
          };
          const jws =
            kind === 'wrong-key'
              ? await sign(attacker, challenge)
              : kind === 'other-challenge'
                ? await sign(owner, otherChallenge)
                : forged;

          const store = new InMemoryNonceStore();
          const rejected = await verifyChallengeResponse(
            { response: { jws }, challenge, ownerKey: owner.publicJwk },
            { clock, nonceStore: store },
          );
          expect(rejected.ok).toBe(false);

          // Nothing was recorded for the real nonce: it is still unused...
          const probe = new InMemoryNonceStore();
          // ...so a genuine approval on the same store still verifies, once.
          const good = await sign(owner, challenge);
          const accepted = await verifyChallengeResponse(
            { response: { jws: good }, challenge, ownerKey: owner.publicJwk },
            { clock, nonceStore: store },
          );
          expect(accepted.ok).toBe(true);
          const replay = await verifyChallengeResponse(
            { response: { jws: good }, challenge, ownerKey: owner.publicJwk },
            { clock, nonceStore: store },
          );
          expect(replay.ok).toBe(false);
          expect(await probe.consume(challenge.nonce)).toBe('consumed');
        },
      ),
      { numRuns: 100 },
    );
  }, 120_000);
});
