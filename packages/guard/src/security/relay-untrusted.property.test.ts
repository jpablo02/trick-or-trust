// Property 13: the Relay is untrusted. The Guard allows only a valid owner response to its own Challenge.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { arbChaosScript, expectedAllow, runGuardWithChaos } from '../testing/index.js';

describe('Relay is untrusted', () => {
  // Feature: guard, Property 13: Guard allows only a valid owner response to its own challenge
  // **Validates: Requirements 7.1, 7.4, 7.5, 7.6, 11.4, 11.5, 20.6, 20.7**
  it('exits 0 if and only if the Relay delivered a response the oracle accepts', async () => {
    await fc.assert(
      fc.asyncProperty(arbChaosScript(4), async (script) => {
        const run = await runGuardWithChaos({ script });
        expect(run.posted).toBeDefined();
        const allow = await expectedAllow({
          answers: run.delivered,
          posted: run.posted!,
          ownerKey: run.keys.owner.publicJwk,
        });
        expect(run.exitCode).toBe(allow ? 0 : 2);
        if (!allow) {
          expect(run.stdout).toEqual([]);
          expect(run.stderr.length).toBeGreaterThan(0);
        }
      }),
      { numRuns: 100 },
    );
  }, 600_000);
});
