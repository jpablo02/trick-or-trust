import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SPEND_WINDOW_MS } from '@trick-or-trust/seal';
import { DailyLedger, LEDGER_FILE_NAME, LEDGER_MAX_BYTES, LEDGER_MAX_ENTRIES, parseLedger } from './ledger.js';

const T0 = 1_800_000_000_000;
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ttt-ledger-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const readEntries = async () => {
  const parsed = parseLedger(await readFile(join(dir, LEDGER_FILE_NAME), 'utf8'));
  if (!parsed.ok) throw new Error('ledger unreadable');
  return parsed.entries;
};

describe('Feature: gatekeeper, Property 13: Daily ledger', () => {
  // **Validates: Requirements 7.2, 7.3, 7.4, 7.8, 22.13**
  it('concurrent decisions equal exact sequential arithmetic and never pass the daily limit', async () => {
    const request = fc.record({
      mandate: fc.constantFrom('m1', 'm2', 'm3'),
      amount: fc.integer({ min: 1, max: 60_000 }),
      approved: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 200_000 }),
        fc.array(request, { minLength: 1, maxLength: 25 }),
        async (max, requests) => {
          const sub = await mkdtemp(join(dir, 'run-'));
          const ledger = new DailyLedger({ dir: sub, clock: () => T0 });
          const results = await Promise.all(
            requests.map((r) =>
              ledger.record({
                mandateId: r.mandate,
                amount: r.amount,
                maxAmountPerDay: max,
                approve: () => r.approved,
              }),
            ),
          );
          // Model: the same requests, decided one after the other in call order.
          const spent = new Map<string, number>();
          requests.forEach((r, i) => {
            const before = spent.get(r.mandate) ?? 0;
            const fits = before + r.amount <= max;
            const expectOk = fits || r.approved;
            expect(results[i]!.ok).toBe(expectOk);
            if (!expectOk) expect(results[i]).toEqual({ ok: false, reason: 'daily_limit_exceeded' });
            if (expectOk) spent.set(r.mandate, before + r.amount);
          });
          const stored = parseLedger(
            await readFile(join(sub, LEDGER_FILE_NAME), 'utf8').catch(() => '{"v":1,"entries":[]}'),
          );
          expect(stored.ok).toBe(true);
          if (!stored.ok) return;
          for (const [mandate, total] of spent) {
            const sum = stored.entries.filter((e) => e.m === mandate).reduce((s, e) => s + e.a, 0);
            expect(sum).toBe(total); // approved purchases are counted too
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  // **Validates: Requirements 7.2, 7.8**
  it('with no approvals, the stored total of a mandate never passes maxAmountPerDay', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 100_000 }),
        fc.array(fc.integer({ min: 1, max: 40_000 }), { minLength: 1, maxLength: 30 }),
        async (max, amounts) => {
          const sub = await mkdtemp(join(dir, 'run-'));
          const ledger = new DailyLedger({ dir: sub, clock: () => T0 });
          await Promise.all(amounts.map((amount) => ledger.record({ mandateId: 'm', amount, maxAmountPerDay: max })));
          const parsed = parseLedger(await readFile(join(sub, LEDGER_FILE_NAME), 'utf8').catch(() => '{"v":1,"entries":[]}'));
          expect(parsed.ok).toBe(true);
          if (!parsed.ok) return;
          expect(parsed.entries.reduce((s, e) => s + e.a, 0)).toBeLessThanOrEqual(max);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe('daily ledger (Requirement 7)', () => {
  it('writes the versioned shape with only m, a, t, and survives a restart', async () => {
    await new DailyLedger({ dir, clock: () => T0 }).record({ mandateId: 'm1', amount: 10_000, maxAmountPerDay: 100_000 });
    const text = await readFile(join(dir, LEDGER_FILE_NAME), 'utf8');
    expect(JSON.parse(text)).toEqual({ v: 1, entries: [{ m: 'm1', a: 10_000, t: T0 }] });
    const again = await new DailyLedger({ dir, clock: () => T0 + 1000 }).record({
      mandateId: 'm1',
      amount: 95_000,
      maxAmountPerDay: 100_000,
    });
    expect(again).toEqual({ ok: false, reason: 'daily_limit_exceeded' });
  });

  it('uses mode 0600 (POSIX)', async () => {
    await new DailyLedger({ dir, clock: () => T0 }).record({ mandateId: 'm1', amount: 1, maxAmountPerDay: 10 });
    if (process.platform !== 'win32') {
      expect((await stat(join(dir, LEDGER_FILE_NAME))).mode & 0o777).toBe(0o600);
    }
  });

  it('drops entries older than the 24 hour window on write', async () => {
    await new DailyLedger({ dir, clock: () => T0 }).record({ mandateId: 'm1', amount: 5, maxAmountPerDay: 10 });
    const later = new DailyLedger({ dir, clock: () => T0 + SPEND_WINDOW_MS + 1 });
    expect((await later.record({ mandateId: 'm1', amount: 10, maxAmountPerDay: 10 })).ok).toBe(true);
    expect(await readEntries()).toEqual([{ m: 'm1', a: 10, t: T0 + SPEND_WINDOW_MS + 1 }]);
  });

  it('an approved purchase over the limit is recorded and counts for later payments', async () => {
    const ledger = new DailyLedger({ dir, clock: () => T0 });
    const r = await ledger.record({ mandateId: 'm', amount: 30_000, maxAmountPerDay: 20_000, approve: () => true });
    expect(r).toEqual({ ok: true, remaining: 0, overDailyLimit: true });
    expect(await ledger.record({ mandateId: 'm', amount: 1, maxAmountPerDay: 20_000 })).toEqual({
      ok: false,
      reason: 'daily_limit_exceeded',
    });
  });

  it.each([
    ['not json', '{nope'],
    ['unknown version', '{"v":2,"entries":[]}'],
    ['extra field (payer)', '{"v":1,"entries":[{"m":"a","a":1,"t":1,"p":"0x1"}]}'],
    ['negative amount', '{"v":1,"entries":[{"m":"a","a":-1,"t":1}]}'],
    ['too many entries', JSON.stringify({ v: 1, entries: Array.from({ length: LEDGER_MAX_ENTRIES + 1 }, () => ({ m: 'a', a: 1, t: 1 })) })],
    ['too large', ' '.repeat(LEDGER_MAX_BYTES + 1)],
  ])('an unreadable ledger (%s) rejects and is never replaced', async (_name, content) => {
    const file = join(dir, LEDGER_FILE_NAME);
    await writeFile(file, content);
    const ledger = new DailyLedger({ dir, clock: () => T0 });
    expect(await ledger.record({ mandateId: 'm', amount: 1, maxAmountPerDay: 10 })).toEqual({
      ok: false,
      reason: 'ledger_unavailable',
    });
    expect(await ledger.check()).toBe(false);
    expect(await readFile(file, 'utf8')).toBe(content);
  });

  it('rejects when the ledger holds 5000 live entries', async () => {
    const file = join(dir, LEDGER_FILE_NAME);
    const entries = Array.from({ length: LEDGER_MAX_ENTRIES }, () => ({ m: 'x', a: 1, t: T0 }));
    await writeFile(file, JSON.stringify({ v: 1, entries }));
    const r = await new DailyLedger({ dir, clock: () => T0 }).record({ mandateId: 'm', amount: 1, maxAmountPerDay: 10 });
    expect(r).toEqual({ ok: false, reason: 'ledger_unavailable' });
  });

  it('rejects when the data directory cannot be written', async () => {
    const blocker = join(dir, 'file');
    await writeFile(blocker, 'x');
    const r = await new DailyLedger({ dir: join(blocker, 'sub'), clock: () => T0 }).record({
      mandateId: 'm',
      amount: 1,
      maxAmountPerDay: 10,
    });
    expect(r).toEqual({ ok: false, reason: 'ledger_unavailable' });
  });
});
