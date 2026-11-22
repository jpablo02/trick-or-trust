// Property 4: denial records hold only hashes and times. Property 5: the action key is stable.
// **Validates: Requirements 2.1, 2.4, 3.1**
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { actionHash } from './cooldown.js';
import { callJson } from './e2e/fatigue-support.js';
import { createE2eHarness, E2E_START_MS, E2E_STORE } from './e2e/harness.js';
import { ASSUME } from './e2e/fatigue-support.js';

const arbSecret = fc.stringMatching(/^[A-Za-z0-9]{14,24}$/);

describe('Property 4: the denial file holds only hashes and times', () => {
  it('has no substring of the raw tool name or input, only 64-char hex hashes and integer times', async () => {
    await fc.assert(
      fc.asyncProperty(arbSecret, arbSecret, arbSecret, async (nameSecret, valueA, valueB) => {
        const tool = `Zz${nameSecret}`;
        const input = { command: `sk_live_${valueA}`, nested: { token: `ghp_${valueB}` } };
        const h = await createE2eHarness();
        h.respondWith(h.keys.attacker); // a wrong signature is a denial after an Owner request
        const run = await h.runGuard({ argv: ASSUME, stdin: callJson(tool, input) });
        expect(run.exitCode).toBe(2);

        const text = h.fs.read(`${E2E_STORE}/retry-denials.json`);
        expect(text).toBeDefined();
        for (const secret of [tool, nameSecret, valueA, valueB, 'sk_live_', 'ghp_', 'command', 'nested', 'token']) {
          expect(text).not.toContain(secret);
        }
        const parsed = JSON.parse(text ?? '') as { version: number; entries: { h: string; at: number }[] };
        expect(Object.keys(parsed).sort()).toEqual(['entries', 'version']);
        expect(parsed.entries).toHaveLength(1);
        for (const entry of parsed.entries) {
          expect(Object.keys(entry).sort()).toEqual(['at', 'h']);
          expect(entry.h).toMatch(/^[0-9a-f]{64}$/);
          expect(Number.isInteger(entry.at)).toBe(true);
          expect(entry.h).toBe(actionHash(tool, input));
          expect(h.clock.now() - entry.at).toBeLessThan(600_000);
          expect(entry.at).toBeGreaterThanOrEqual(E2E_START_MS);
        }
      }),
      { numRuns: 3 },
    );
  }, 120_000);

  it('only keeps entries younger than the cooldown when a new denial is written', async () => {
    const h = await createE2eHarness();
    const old = { h: 'a'.repeat(64), at: E2E_START_MS - 700_000 };
    const fresh = { h: 'b'.repeat(64), at: E2E_START_MS - 1000 };
    h.fs.seedFile(`${E2E_STORE}/retry-denials.json`, JSON.stringify({ version: 1, entries: [old, fresh] }), 0o600);
    h.respondWith(h.keys.attacker);
    const run = await h.runGuard({ argv: ASSUME });
    expect(run.exitCode).toBe(2);
    const parsed = JSON.parse(h.fs.read(`${E2E_STORE}/retry-denials.json`) ?? '') as { entries: { h: string }[] };
    expect(parsed.entries.map((e) => e.h)).toContain(fresh.h);
    expect(parsed.entries.map((e) => e.h)).not.toContain(old.h);
    expect(h.fs.modeOf(`${E2E_STORE}/retry-denials.json`)).toBe(0o600);
  }, 60_000);
});

describe('Property 5: the action hash is stable', () => {
  const arbInput = fc.dictionary(fc.stringMatching(/^[a-z]{1,5}$/), fc.oneof(fc.string(), fc.integer(), fc.boolean()), { minKeys: 1, maxKeys: 5 });

  it('does not depend on key order', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z]{1,10}$/), arbInput, (tool, input) => {
        const reversed = Object.fromEntries(Object.entries(input).reverse());
        expect(actionHash(tool, reversed)).toBe(actionHash(tool, input));
      }),
    );
  });

  it('changes with the tool name or any value', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z]{1,10}$/), arbInput, fc.string(), (tool, input, extra) => {
        const key = Object.keys(input)[0] as string;
        expect(actionHash(`${tool}x`, input)).not.toBe(actionHash(tool, input));
        expect(actionHash(tool, { ...input, [key]: `${String(input[key])}|${extra}` })).not.toBe(actionHash(tool, input));
      }),
    );
  });
});
