// Feature: guard, Property 16
// Property 16: Each response is accepted at most once.
// **Validates: Requirements 7.2, 11.3, 11.9, 20.3**
import {
  createChallenge,
  InMemoryNonceStore,
  signChallenge,
  verifyChallengeResponse,
  type NonceStore,
} from '@trick-or-trust/seal';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CHAOS_START_MS, ownerKey, runGuardWithChaos } from '../testing/index.js';

const NUM_RUNS = 100;
const MAX_REPLAYS = 10;

const arbReplays = fc.integer({ min: 1, max: MAX_REPLAYS });

/** Wraps a real store and records every `consume` outcome, so the test can count recordings. */
function recordingStore(): { store: NonceStore; outcomes: string[] } {
  const inner = new InMemoryNonceStore();
  const outcomes: string[] = [];
  return {
    outcomes,
    store: {
      consume: async (nonce) => {
        const outcome = await inner.consume(nonce);
        outcomes.push(outcome);
        return outcome;
      },
    },
  };
}

describe('Property 16: Each response is accepted at most once', () => {
  it('denies every replay of an accepted response at the hook, one invocation per replay', async () => {
    await fc.assert(
      fc.asyncProperty(arbReplays, async (replays) => {
        const first = await runGuardWithChaos({
          script: [{ kind: 'signed', signer: 'owner', target: 'posted', delayMs: 0 }],
        });
        expect(first.exitCode).toBe(0);
        expect(first.log).toMatchObject([{ decision: 'allow' }]);
        const jws = (JSON.parse(first.delivered[0]!.body) as { jws: string }).jws;

        for (let i = 0; i < replays; i += 1) {
          const replay = await runGuardWithChaos({ script: [{ kind: 'forged', jws, delayMs: 0 }] });
          expect(replay.exitCode).toBe(2);
          expect(replay.stdout).toEqual([]);
          expect(replay.log).toMatchObject([{ decision: 'deny' }]);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  }, 300_000);

  it('accepts the first use in one Nonce_Store and denies every replay, recording the nonce once', async () => {
    const owner = await ownerKey();
    await fc.assert(
      fc.asyncProperty(arbReplays, fc.integer({ min: 1, max: 280 }), async (replays, lifetime) => {
        const created = createChallenge(
          { audience: 'did:jwk:agent', purpose: 'send a message', lifetimeSeconds: lifetime },
          { clock: () => CHAOS_START_MS },
        );
        if (!created.ok) throw new Error('createChallenge failed');
        const challenge = created.value;
        const signed = await signChallenge({ ownerKey: owner.signer, challenge });
        if (!signed.ok) throw new Error('signChallenge failed');

        const { store, outcomes } = recordingStore();
        const ctx = { clock: () => CHAOS_START_MS, nonceStore: store };
        const args = { response: signed.value, challenge, ownerKey: owner.publicJwk };

        const first = await verifyChallengeResponse(args, ctx);
        expect(first.ok).toBe(true);
        for (let i = 0; i < replays; i += 1) {
          const replay = await verifyChallengeResponse(args, ctx);
          expect(replay).toMatchObject({ ok: false, reason: 'nonce_reused' });
        }
        expect(outcomes.filter((o) => o === 'consumed')).toHaveLength(1);
        expect(outcomes).toHaveLength(1 + replays);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
