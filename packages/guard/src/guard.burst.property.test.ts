// Bug condition exploration (Property 1, burst and variations part). EXPECTED TO FAIL on unfixed code.
// Requirements 1.4, 2.10.
// **Validates: Requirements 2.10**
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createE2eHarness, E2E_START_MS, E2E_STORE } from './e2e/harness.js';
import {
  ASSUME,
  callJson,
  fakeHash,
  ownerMessages,
  PAUSED_TEXT,
  relayPosts,
  seedDenials,
  stderrOf,
} from './e2e/fatigue-support.js';

const VARIATIONS = ['echo hola', 'echo hola ', 'echo  hola'];
const arbAges = fc.uniqueArray(fc.integer({ min: 1, max: 590 }), { minLength: 3, maxLength: 3 });

describe('Property 1 (exploration): the burst limit pauses every sensitive call', () => {
  it('three recent denials of other actions: echo hola and its whitespace variations are owner_paused', async () => {
    await fc.assert(
      fc.asyncProperty(arbAges, async (agesSeconds) => {
        const h = await createE2eHarness();
        h.respondWith(undefined);
        seedDenials(
          h,
          E2E_STORE,
          agesSeconds.map((age, i) => ({ h: fakeHash(i + 1), at: E2E_START_MS - age * 1000 })),
        );
        const logBefore = h.fs.read(`${E2E_STORE}/retry-denials.json`);

        for (const command of VARIATIONS) {
          const run = await h.runGuard({ argv: ASSUME, stdin: callJson('Bash', { command }) });
          expect(run.exitCode).toBe(2);
          expect(stderrOf(run)).toContain(PAUSED_TEXT);
          expect(run.virtualMs).toBeLessThan(5_000);
        }
        expect(relayPosts(h)).toBe(0);
        expect(ownerMessages(h)).toBe(0);
        // A paused call is never recorded, so the file is unchanged.
        expect(h.fs.read(`${E2E_STORE}/retry-denials.json`)).toBe(logBefore);
      }),
      { numRuns: 2 },
    );
  }, 120_000);
});

// ---- Properties 7, 8 and 9 (design) ---------------------------------------------------------

const arbBurstAges = fc.integer({ min: 1, max: 20 }).chain((burst) =>
  fc.tuple(
    fc.constant(burst),
    fc.uniqueArray(fc.integer({ min: 1, max: 590 }), { minLength: burst, maxLength: burst }),
  ),
);
const arbCall = fc.record({
  tool: fc.stringMatching(/^[A-Za-z][A-Za-z0-9_]{0,11}$/),
  command: fc.stringMatching(/^[a-z ]{1,20}$/),
});
const RECORDS_FILE = `${E2E_STORE}/retry-denials.json`;
const seedAges = (h: Awaited<ReturnType<typeof createE2eHarness>>, ages: readonly number[]): void =>
  seedDenials(
    h,
    E2E_STORE,
    ages.map((age, i) => ({ h: fakeHash(i + 1), at: E2E_START_MS - age * 1000 })),
  );

describe('Property 7: the burst limit pauses every sensitive call', () => {
  it('B active records give owner_paused before the binding is read, with no Relay post and no message', async () => {
    await fc.assert(
      fc.asyncProperty(arbBurstAges, arbCall, async ([burst, ages], call) => {
        // No binding: reaching the binding step would give a binding code instead of owner_paused.
        const h = await createE2eHarness({ bound: false, env: { TTT_GUARD_DENIAL_BURST: String(burst) } });
        seedAges(h, ages);
        for (const command of [call.command, `${call.command} `, ` ${call.command}`]) {
          const run = await h.runGuard({ argv: ASSUME, stdin: callJson(call.tool, { command }) });
          expect(run.exitCode).toBe(2);
          expect(stderrOf(run)).toContain(PAUSED_TEXT);
          expect(run.log.at(-1)).toMatchObject({ decision: 'deny', reason: PAUSED_TEXT });
        }
        expect(relayPosts(h)).toBe(0);
        expect(ownerMessages(h)).toBe(0);
      }),
      { numRuns: 5 },
    );
  }, 120_000);
});

describe('Property 8: owner_paused never extends the pause', () => {
  it('leaves the file unchanged and ends exactly when the oldest record leaves the window', async () => {
    await fc.assert(
      fc.asyncProperty(arbBurstAges, arbCall, async ([burst, ages], call) => {
        const h = await createE2eHarness({ env: { TTT_GUARD_DENIAL_BURST: String(burst) } });
        seedAges(h, ages);
        const before = h.fs.read(RECORDS_FILE);
        const stdin = callJson(call.tool, { command: call.command });

        expect((await h.runGuard({ argv: ASSUME, stdin })).exitCode).toBe(2);
        expect(h.fs.read(RECORDS_FILE)).toBe(before);

        const toExpiry = 600_000 - Math.max(...ages) * 1000;
        await h.clock.advance(toExpiry - 1);
        const stillPaused = await h.runGuard({ argv: ASSUME, stdin });
        expect(stderrOf(stillPaused)).toContain(PAUSED_TEXT);
        expect(h.fs.read(RECORDS_FILE)).toBe(before);
        expect(relayPosts(h)).toBe(0);

        await h.clock.advance(1);
        h.respondWith(h.keys.owner);
        const open = await h.runGuard({ argv: ASSUME, stdin });
        expect(open.exitCode, stderrOf(open)).toBe(0);
        expect(relayPosts(h)).toBe(1);
      }),
      { numRuns: 4 },
    );
  }, 180_000);
});

describe('Property 9: fewer denials than the threshold change nothing', () => {
  it('B - 1 active records and a new action follow the normal approval flow', async () => {
    await fc.assert(
      fc.asyncProperty(arbBurstAges, arbCall, async ([burst, ages], call) => {
        const h = await createE2eHarness({ env: { TTT_GUARD_DENIAL_BURST: String(burst) } });
        seedAges(h, ages.slice(1));
        h.respondWith(h.keys.owner);
        const run = await h.runGuard({ argv: ASSUME, stdin: callJson(call.tool, { command: call.command }) });
        expect(run.exitCode, stderrOf(run)).toBe(0);
        expect(relayPosts(h)).toBe(1);
        expect(ownerMessages(h)).toBe(1);
      }),
      { numRuns: 5 },
    );
  }, 120_000);
});
