import { describe, expect, it } from 'vitest';
import {
  appendSpend,
  createLedgerMutex,
  LEDGER_FILE,
  LEDGER_LOCK_FILE,
  LOCK_STALE_MS,
  LOCK_WAIT_MS,
  MAX_LEDGER_BYTES,
  MAX_LEDGER_ENTRIES,
  parseLedger,
  pruneLedger,
  readLedger,
  serializeLedger,
  transactLedger,
  type LedgerDeps,
} from './ledger.js';
import { createMemoryPayFs, createVirtualClock } from './testing/memory-fs.js';

const STORE = '/store';
const LEDGER = `${STORE}/${LEDGER_FILE}`;
const LOCK = `${STORE}/${LEDGER_LOCK_FILE}`;
const DAY = 86_400_000;

function setup(start = 1_800_000_000_000) {
  const clock = createVirtualClock(start);
  const fs = createMemoryPayFs({ clock });
  let n = 0;
  const deps: LedgerDeps = {
    fs,
    clock,
    storeDir: STORE,
    random: (bytes) => Uint8Array.from({ length: bytes }, () => n++ & 0xff),
    mutex: createLedgerMutex(),
  };
  return { clock, fs, deps };
}

describe('parseLedger and serializeLedger', () => {
  it('round trips entries', () => {
    const entries = [
      { at: 1, amount: 10, mandateId: 'm1' },
      { at: 2, amount: 20, mandateId: null },
    ];
    expect(parseLedger(serializeLedger(entries))).toEqual({ ok: true, value: entries });
    expect(parseLedger(serializeLedger([]))).toEqual({ ok: true, value: [] });
  });

  it('refuses any deviation from version 1', () => {
    const good = { at: 5, amount: 5, mandateId: 'm' };
    const text = (entries: unknown, extra: Record<string, unknown> = {}, v: unknown = 1) => JSON.stringify({ v, entries, ...extra });
    for (const bad of [
      'not json',
      '',
      '[]',
      'null',
      text([good], {}, 2),
      text([good], {}, '1'),
      text([good], { extra: 1 }),
      JSON.stringify({ v: 1 }),
      text('x'),
      text([{ ...good, at: -1 }]),
      text([{ ...good, at: 1.5 }]),
      text([{ ...good, amount: 0 }]),
      text([{ ...good, amount: 1.5 }]),
      text([{ ...good, amount: Number.MAX_SAFE_INTEGER + 2 }]),
      text([{ ...good, amount: '5' }]),
      text([{ ...good, mandateId: 5 }]),
      text([{ ...good, mandateId: '' }]),
      text([{ ...good, mandateId: 'x'.repeat(257) }]),
      text([{ at: 5, amount: 5 }]),
      text([{ ...good, note: 'seller text' }]),
      text([null]),
      text(Array.from({ length: MAX_LEDGER_ENTRIES + 1 }, () => good)),
      `${' '.repeat(MAX_LEDGER_BYTES)}{"v":1,"entries":[]}`,
    ]) {
      expect(parseLedger(bad).ok, bad.slice(0, 60)).toBe(false);
    }
    expect(parseLedger(text(Array.from({ length: MAX_LEDGER_ENTRIES }, () => good))).ok).toBe(true);
  });

  it('prunes entries older than 24 hours and keeps the boundary and the future', () => {
    const now = 10 * DAY;
    const entries = [
      { at: now - DAY - 1, amount: 1, mandateId: 'a' },
      { at: now - DAY, amount: 2, mandateId: 'a' },
      { at: now - DAY + 1, amount: 3, mandateId: 'a' },
      { at: now + 5, amount: 4, mandateId: 'a' },
    ];
    expect(pruneLedger(entries, now).map((e) => e.amount)).toEqual([3, 4]);
  });
});

describe('transactLedger', () => {
  it('treats a missing file as an empty ledger and writes the first entry with mode 0600', async () => {
    const { clock, fs, deps } = setup();
    const result = await appendSpend(deps, 10_000, 'm1');
    expect(result.ok).toBe(true);
    expect(parseLedger(fs.text(LEDGER) ?? '')).toEqual({ ok: true, value: [{ at: clock.now(), amount: 10_000, mandateId: 'm1' }] });
    expect(fs.files.get(LEDGER)?.mode).toBe(0o600);
    expect(fs.files.has(LOCK)).toBe(false);
  });

  it('gives the step the entries and the instant taken under the lock, and writes nothing without an append', async () => {
    const { clock, fs, deps } = setup();
    await appendSpend(deps, 5, 'm1');
    const before = fs.text(LEDGER);
    clock.advance(1234);
    const seen: unknown[] = [];
    const result = await transactLedger(deps, (entries, now) => {
      seen.push(entries.length, now);
      return { value: 'decided' };
    });
    expect(result).toMatchObject({ ok: true, value: 'decided' });
    expect(seen).toEqual([1, clock.now()]);
    expect(fs.text(LEDGER)).toBe(before);
    expect(fs.log.filter((l) => l === `write ${LEDGER}`)).toHaveLength(1);
  });

  it('drops entries older than the window on write and keeps the others in order', async () => {
    const { clock, fs, deps } = setup();
    await appendSpend(deps, 1, 'old');
    clock.advance(DAY + 1);
    await appendSpend(deps, 2, 'new');
    expect(parseLedger(fs.text(LEDGER) ?? '')).toEqual({ ok: true, value: [{ at: clock.now(), amount: 2, mandateId: 'new' }] });
  });

  it('records an approval outside a mandate with no mandate id', async () => {
    const { fs, deps } = setup();
    await appendSpend(deps, 77, null);
    const parsed = parseLedger(fs.text(LEDGER) ?? '');
    expect(parsed.ok && parsed.value[0]?.mandateId).toBeNull();
  });

  it('releases the lock after success, after a failure and when the step throws', async () => {
    const { fs, deps } = setup();
    await appendSpend(deps, 1, 'm');
    expect(fs.files.has(LOCK)).toBe(false);
    const thrown = await transactLedger(deps, () => {
      throw new Error('boom');
    });
    expect(thrown).toEqual({ ok: false, code: 'ledger_unreadable' });
    expect(fs.files.has(LOCK)).toBe(false);
    fs.failWhen((op, path) => op === 'write' && path === LEDGER);
    expect(await appendSpend(deps, 1, 'm')).toEqual({ ok: false, code: 'ledger_unreadable' });
    expect(fs.files.has(LOCK)).toBe(false);
  });

  it('keeps the old ledger when the write fails, and denies', async () => {
    const { fs, deps } = setup();
    await appendSpend(deps, 1, 'm');
    const before = fs.text(LEDGER);
    fs.failWhen((op, path) => op === 'write' && path === LEDGER);
    expect(await appendSpend(deps, 2, 'm')).toEqual({ ok: false, code: 'ledger_unreadable' });
    fs.failWhen(undefined);
    expect(fs.text(LEDGER)).toBe(before);
  });

  it('fails with ledger_unreadable when the lock cannot be created', async () => {
    const { fs, deps } = setup();
    fs.failWhen((op) => op === 'create');
    expect(await appendSpend(deps, 1, 'm')).toEqual({ ok: false, code: 'ledger_unreadable' });
    expect(fs.files.has(LEDGER)).toBe(false);
  });

  it('is busy after 5 seconds when a fresh lock stays', async () => {
    const { clock, fs, deps } = setup();
    fs.seed(LOCK, 'someone-else');
    const startedAt = clock.now();
    expect(await appendSpend(deps, 1, 'm')).toEqual({ ok: false, code: 'ledger_busy' });
    expect(clock.now() - startedAt).toBeGreaterThanOrEqual(LOCK_WAIT_MS);
    expect(clock.now() - startedAt).toBeLessThan(LOCK_WAIT_MS + 1000);
    expect(fs.text(LOCK)).toBe('someone-else');
    expect(fs.files.has(LEDGER)).toBe(false);
  });

  it('removes a stale lock once and goes on', async () => {
    const { clock, fs, deps } = setup();
    fs.seed(LOCK, 'crashed', clock.now() - LOCK_STALE_MS - 1);
    expect((await appendSpend(deps, 1, 'm')).ok).toBe(true);
    expect(fs.files.has(LOCK)).toBe(false);
    // A lock that stays under 30 s old for the whole 5 s wait is not reclaimed.
    const young = setup();
    young.fs.seed(LOCK, 'young', young.clock.now() - (LOCK_STALE_MS - LOCK_WAIT_MS - 1000));
    expect(await appendSpend(young.deps, 1, 'm')).toEqual({ ok: false, code: 'ledger_busy' });
    expect(young.fs.text(LOCK)).toBe('young');
  });

  it('does not remove a lock that is no longer its own', async () => {
    const { fs, deps } = setup();
    const result = await transactLedger(deps, () => {
      fs.seed(LOCK, 'taken-over');
      return { value: 1 };
    });
    expect(result.ok).toBe(true);
    expect(fs.text(LOCK)).toBe('taken-over');
  });

  it('serializes callers of one process: no update is lost', async () => {
    const { fs, deps } = setup();
    const results = await Promise.all(Array.from({ length: 25 }, (_, i) => appendSpend(deps, i + 1, 'm')));
    expect(results.every((r) => r.ok)).toBe(true);
    const parsed = parseLedger(fs.text(LEDGER) ?? '');
    expect(parsed.ok && parsed.value.reduce((s, e) => s + e.amount, 0)).toBe((25 * 26) / 2);
  });

  it('denies a new payment with ledger_full at 1000 entries in the window, and still lets a read-only step run', async () => {
    const { clock, fs, deps } = setup();
    const entries = Array.from({ length: MAX_LEDGER_ENTRIES }, (_, i) => ({ at: clock.now() - i, amount: 1, mandateId: 'm' }));
    fs.seed(LEDGER, serializeLedger(entries));
    const before = fs.text(LEDGER);
    expect(await appendSpend(deps, 1, 'm')).toEqual({ ok: false, code: 'ledger_full' });
    expect(fs.text(LEDGER)).toBe(before);
    expect((await transactLedger(deps, (e) => ({ value: e.length }))).ok).toBe(true);
    // Entries that fell out of the window make room.
    clock.advance(DAY + 1000);
    expect((await appendSpend(deps, 1, 'm')).ok).toBe(true);
  });

  it('denies with ledger_full when the file would pass 128 KiB', async () => {
    const { clock, fs, deps } = setup();
    const entries: { at: number; amount: number; mandateId: string }[] = [];
    const id = 'x'.repeat(256);
    while (Buffer.byteLength(serializeLedger(entries), 'utf8') < MAX_LEDGER_BYTES - 200) {
      entries.push({ at: clock.now(), amount: 1, mandateId: id });
    }
    fs.seed(LEDGER, serializeLedger(entries));
    expect(await appendSpend(deps, 1, id)).toEqual({ ok: false, code: 'ledger_full' });
  });
});

describe('readLedger', () => {
  it('reads a valid ledger, an absent file as empty, and refuses damage', async () => {
    const { fs } = setup();
    expect(await readLedger(fs, STORE)).toEqual({ ok: true, entries: [] });
    fs.seed(LEDGER, serializeLedger([{ at: 1, amount: 2, mandateId: 'm' }]));
    expect(await readLedger(fs, STORE)).toEqual({ ok: true, entries: [{ at: 1, amount: 2, mandateId: 'm' }] });
    fs.seed(LEDGER, '{"v":1,"entries":[{"at":1}]}');
    expect(await readLedger(fs, STORE)).toEqual({ ok: false, code: 'ledger_unreadable' });
    fs.failWhen((op) => op === 'exists');
    expect(await readLedger(fs, STORE)).toEqual({ ok: false, code: 'ledger_unreadable' });
  });
});
