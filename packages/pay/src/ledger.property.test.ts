import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decidePayment } from './decide.js';
import {
  createLedgerMutex,
  LEDGER_FILE,
  LEDGER_LOCK_FILE,
  MAX_LEDGER_BYTES,
  parseLedger,
  serializeLedger,
  transactLedger,
  type LedgerDeps,
} from './ledger.js';
import { DAY_MS, goodRequirement, NOW, ORIGIN, PAYER, verifiedMandate } from './testing/arbitraries.js';
import { createMemoryPayFs, createVirtualClock } from './testing/memory-fs.js';

const STORE = '/store';
const LEDGER = `${STORE}/${LEDGER_FILE}`;
const LOCK = `${STORE}/${LEDGER_LOCK_FILE}`;
const RUNS = { numRuns: 150 };

function world(jitter: readonly number[]) {
  const clock = createVirtualClock(NOW);
  let j = 0;
  const fs = createMemoryPayFs({ clock, jitter: () => (jitter.length === 0 ? 0 : (jitter[j++ % jitter.length] as number)) });
  let n = 0;
  const base = {
    fs,
    clock,
    storeDir: STORE,
    random: (bytes: number) => Uint8Array.from({ length: bytes }, () => n++ & 0xff),
  };
  return { clock, fs, base };
}

/** Counts of decisions over all runs, so the property is shown not to be vacuous. */
const stats = { allow: 0, ask: 0, deny: 0 };

interface Allowed {
  at: number;
  amount: number;
}

describe('Feature: agent-payments, Property 15: ledger under concurrency', () => {
  it('the total of allowed payments in any 24 hour window never passes the daily limit', async () => {
    const round = fc.record({
      gapMs: fc.integer({ min: 0, max: 14 * 3_600_000 }),
      amounts: fc.array(fc.integer({ min: 1, max: 60_000 }), { minLength: 1, maxLength: 6 }),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.array(round, { minLength: 1, maxLength: 8 }),
        fc.array(fc.integer({ min: 0, max: 4 }), { maxLength: 30 }),
        fc.integer({ min: 60_000, max: 400_000 }),
        async (rounds, jitter, maxPerDay) => {
          const { clock, fs, base } = world(jitter);
          const mandate = verifiedMandate({ limits: { maxAmountPerPayment: 60_000, maxAmountPerDay: maxPerDay } });
          // Two simulated processes: separate mutexes over the same files, so only the lock file serializes them.
          const processes: LedgerDeps[] = [
            { ...base, mutex: createLedgerMutex() },
            { ...base, mutex: createLedgerMutex() },
          ];
          const allowed: Allowed[] = [];
          let attempt = 0;
          for (const { gapMs, amounts } of rounds) {
            clock.advance(gapMs);
            const outcomes = await Promise.all(
              amounts.map((amount) => {
                const deps = processes[attempt++ % processes.length] as LedgerDeps;
                return transactLedger(deps, (entries, now) => {
                  const decision = decidePayment({
                    requirement: goodRequirement(amount),
                    origin: ORIGIN,
                    now,
                    payerAddress: PAYER,
                    candidates: [mandate],
                    ledgerEntries: entries,
                  });
                  stats[decision.kind] += 1;
                  if (decision.kind !== 'allow') return { value: decision.kind };
                  allowed.push({ at: now, amount });
                  return { value: 'allow' as const, append: { amount, mandateId: mandate.id } };
                });
              }),
            );
            // Two processes can starve one another for more than 5 s: that is a legitimate ledger_busy, and the step never ran.
            for (const outcome of outcomes) if (!outcome.ok) expect(outcome.code).toBe('ledger_busy');
          }
          for (const a of allowed) {
            const windowTotal = allowed.filter((b) => b.at > a.at - DAY_MS && b.at <= a.at).reduce((sum, b) => sum + b.amount, 0);
            expect(windowTotal).toBeLessThanOrEqual(maxPerDay);
          }
          // The ledger holds exactly the allowed payments of the last window, in the order they were decided.
          const parsed = parseLedger(fs.text(LEDGER) ?? serializeLedger([]));
          expect(parsed.ok).toBe(true);
          if (parsed.ok && allowed.length > 0) {
            const lastAt = (allowed.at(-1) as Allowed).at;
            const inWindow = allowed.filter((a) => a.at > lastAt - DAY_MS).map((a) => [a.at, a.amount]);
            const recorded = parsed.value.filter((e) => e.at > lastAt - DAY_MS).map((e) => [e.at, e.amount]);
            expect(recorded).toEqual(inWindow);
          }
          expect(fs.files.has(LOCK)).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it('the runs above made both allow and ask decisions', () => {
    expect(stats.allow).toBeGreaterThan(20);
    expect(stats.ask).toBeGreaterThan(20);
    expect(stats.deny).toBe(0);
  });

  it('records every concurrent payment of one process exactly once (no lost update)', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.integer({ min: 1, max: 1000 }), { minLength: 1, maxLength: 20 }), fc.array(fc.integer({ min: 0, max: 4 }), { maxLength: 30 }), async (amounts, jitter) => {
        const { fs, base } = world(jitter);
        const deps: LedgerDeps = { ...base, mutex: createLedgerMutex() };
        const results = await Promise.all(amounts.map((amount) => transactLedger(deps, () => ({ value: amount, append: { amount, mandateId: 'm' } }))));
        expect(results.every((r) => r.ok)).toBe(true);
        const parsed = parseLedger(fs.text(LEDGER) ?? '');
        expect(parsed.ok && parsed.value.map((e) => e.amount).sort((a, b) => a - b)).toEqual([...amounts].sort((a, b) => a - b));
      }),
      RUNS,
    );
  });

  it('a failed write denies: no allow is reported and the ledger never counts the payment', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.integer({ min: 1, max: 50_000 }), { minLength: 1, maxLength: 12 }),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 12 }),
        async (amounts, failures) => {
          const { fs, base } = world([1, 0, 2]);
          const deps: LedgerDeps = { ...base, mutex: createLedgerMutex() };
          let writes = 0;
          fs.failWhen((op, path) => op === 'write' && path === LEDGER && failures[writes++ % failures.length] === true);
          const mandate = verifiedMandate({ limits: { maxAmountPerPayment: 50_000, maxAmountPerDay: 1_000_000 } });
          const allowedAndRecorded: number[] = [];
          for (const amount of amounts) {
            const outcome = await transactLedger(deps, (entries, now) => {
              const d = decidePayment({
                requirement: goodRequirement(amount),
                origin: ORIGIN,
                now,
                payerAddress: PAYER,
                candidates: [mandate],
                ledgerEntries: entries,
              });
              return d.kind === 'allow' ? { value: 'allow', append: { amount, mandateId: mandate.id } } : { value: d.kind };
            });
            if (outcome.ok && outcome.value === 'allow') allowedAndRecorded.push(amount);
            if (!outcome.ok) expect(outcome.code).toBe('ledger_unreadable');
          }
          const parsed = parseLedger(fs.text(LEDGER) ?? serializeLedger([]));
          expect(parsed.ok && parsed.value.map((e) => e.amount)).toEqual(allowedAndRecorded);
          expect(fs.files.has(LOCK)).toBe(false);
        },
      ),
      RUNS,
    );
  });
});

describe('Feature: agent-payments, Property 16 (ledger): damaged state never resets', () => {
  const validEntry = { at: 5, amount: 5, mandateId: 'm' };
  const damaged = fc.oneof(
    fc.string(),
    fc.string({ unit: 'binary' }),
    fc.json(),
    fc.anything().map((v) => JSON.stringify(v) ?? 'undefined'),
    fc.constantFrom('', '   ', 'null', '[]', '{}', '{"v":1}', '{"v":2,"entries":[]}', '{"v":1,"entries":null}', '{"v":1,"entries":[],"x":1}'),
    fc.integer({ min: 2, max: 99 }).map((v) => JSON.stringify({ v, entries: [validEntry] })),
    fc.constantFrom(-1, 0, 1.5, Number.NaN, '5').map((amount) => JSON.stringify({ v: 1, entries: [{ ...validEntry, amount }] })),
    fc.constantFrom(-1, 1.5, '5', null).map((at) => JSON.stringify({ v: 1, entries: [{ ...validEntry, at }] })),
    fc.nat({ max: 50 }).map((extra) => `${serializeLedger([validEntry]).trimEnd().slice(0, -2)}${'x'.repeat(extra)}`),
    fc.constant(`{"v":1,"entries":[],"pad":"${'x'.repeat(MAX_LEDGER_BYTES)}"}`),
    fc.constant(serializeLedger([validEntry]).slice(0, 10)),
  );

  it('denies with ledger_unreadable, never runs the decision and leaves the file as it was', async () => {
    await fc.assert(
      fc.asyncProperty(damaged, async (text) => {
        fc.pre(!parseLedger(text).ok);
        const { fs, base } = world([]);
        fs.seed(LEDGER, text);
        let ran = 0;
        const outcome = await transactLedger({ ...base, mutex: createLedgerMutex() }, () => {
          ran += 1;
          return { value: 'allow', append: { amount: 1, mandateId: 'm' } };
        });
        expect(outcome).toEqual({ ok: false, code: 'ledger_unreadable' });
        expect(ran).toBe(0);
        expect(fs.text(LEDGER)).toBe(text);
        expect(fs.log.some((l) => l.startsWith('write '))).toBe(false);
        expect(fs.files.has(LOCK)).toBe(false);
      }),
      { numRuns: 300 },
    );
  });

  it('denies when the file cannot be read or checked, and leaves it as it was', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom<'read' | 'exists'>('read', 'exists'), async (broken) => {
        const { fs, base } = world([]);
        const text = serializeLedger([validEntry]);
        fs.seed(LEDGER, text);
        fs.failWhen((op, path) => op === broken && path === LEDGER);
        let ran = 0;
        const outcome = await transactLedger({ ...base, mutex: createLedgerMutex() }, () => {
          ran += 1;
          return { value: 1, append: { amount: 1, mandateId: 'm' } };
        });
        fs.failWhen(undefined);
        expect(outcome).toEqual({ ok: false, code: 'ledger_unreadable' });
        expect(ran).toBe(0);
        expect(fs.text(LEDGER)).toBe(text);
      }),
      { numRuns: 20 },
    );
  });

  it('a damaged ledger never lets a payment through, however many times it is tried', async () => {
    await fc.assert(
      fc.asyncProperty(damaged, fc.integer({ min: 1, max: 5 }), async (text, tries) => {
        fc.pre(!parseLedger(text).ok);
        const { fs, base } = world([]);
        fs.seed(LEDGER, text);
        const deps: LedgerDeps = { ...base, mutex: createLedgerMutex() };
        for (let i = 0; i < tries; i += 1) {
          const outcome = await transactLedger(deps, () => ({ value: 'allow', append: { amount: 1, mandateId: 'm' } }));
          expect(outcome.ok).toBe(false);
        }
        expect(fs.text(LEDGER)).toBe(text);
      }),
      { numRuns: 100 },
    );
  });
});
