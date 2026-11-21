// Feature: guard, Property 31: Posted challenge carries the agent identity and a fresh nonce
// Validates: Requirements 10.2, 10.3
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_BUDGET_SECONDS } from '../core/budget.js';
import { CHAOS_START_MS, runGuardWithChaos } from '../testing/chaos-run.js';
import { arbValidAnswer } from '../testing/relay-chaos.js';

const arbToolName = fc.stringMatching(/^[A-Za-z][A-Za-z0-9_]{0,30}$/);
const arbTarget = fc.stringMatching(/^[A-Za-z0-9 ./_-]{0,80}$/);
const arbField = fc.constantFrom('command', 'path', 'file_path', 'target', 'url', 'other');

const arbCase = fc.record({
  toolName: arbToolName,
  field: arbField,
  target: arbTarget,
  answer: arbValidAnswer,
});

describe('Property 31: posted challenge carries the agent identity and a fresh nonce', () => {
  it('posts audience = Agent_Did, a never-seen nonce and expiresAt = now + Time_Budget', async () => {
    const seenNonces = new Set<string>();
    await fc.assert(
      fc.asyncProperty(arbCase, async ({ toolName, field, target, answer }) => {
        const run = await runGuardWithChaos({
          script: [answer],
          stdinText: JSON.stringify({ tool_name: toolName, tool_input: { [field]: target } }),
        });

        const posted = run.posted;
        expect(posted).toBeDefined();
        if (posted === undefined) return;

        // 10.2: the audience is the Agent_Did.
        expect(posted.audience).toBe(run.keys.agent.did);

        // 10.3: unique nonce, different from every earlier Challenge's nonce.
        expect(posted.nonce.length).toBeGreaterThan(0);
        expect(seenNonces.has(posted.nonce)).toBe(false);
        seenNonces.add(posted.nonce);

        // 10.3: expiry in the future by the Time_Budget remaining when the Challenge was created.
        // The virtual clock does not move before the Challenge is created, so the budget is the maximum.
        expect(posted.expiresAt).toBeGreaterThan(CHAOS_START_MS);
        expect(posted.expiresAt).toBe(CHAOS_START_MS + MAX_BUDGET_SECONDS * 1000);
      }),
      { numRuns: 100 },
    );
  }, 120_000);
});
