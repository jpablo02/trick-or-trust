import { describe, expect, it } from 'vitest';
import {
  addMandate,
  MANDATES_FILE,
  MAX_CREDENTIAL_LENGTH,
  MAX_MANDATE_STORE_BYTES,
  MAX_MANDATES,
  parseMandateStore,
  readMandateStore,
  serializeMandateStore,
} from './mandate-store.js';
import { createMemoryPayFs } from './testing/memory-fs.js';

const STORE = '/store';
const FILE = `${STORE}/${MANDATES_FILE}`;
const cred = (n: number): string => `eyJhbGciOiJFUzI1NiJ9.payload${n}.sig${n}~`;

describe('mandate store format', () => {
  it('round trips credentials in order', () => {
    const list = [cred(1), cred(2), cred(3)];
    expect(parseMandateStore(serializeMandateStore(list))).toEqual({ ok: true, credentials: list });
    expect(parseMandateStore(serializeMandateStore([]))).toEqual({ ok: true, credentials: [] });
  });

  it('refuses a wrong version, shape, extra field, bad credential text or too many mandates', () => {
    const text = (mandates: unknown, extra: Record<string, unknown> = {}, v: unknown = 1) => JSON.stringify({ v, mandates, ...extra });
    for (const bad of [
      '',
      'nope',
      '[]',
      text([], {}, 2),
      text([], { extra: true }),
      text('x'),
      text([{ credential: 5 }]),
      text([{ credential: '' }]),
      text([{ credential: 'has space' }]),
      text([{ credential: 'a'.repeat(MAX_CREDENTIAL_LENGTH + 1) }]),
      text([{ credential: 'abc', note: 'x' }]),
      text([cred(1)]),
      text(Array.from({ length: MAX_MANDATES + 1 }, (_, i) => ({ credential: cred(i) }))),
      `${' '.repeat(MAX_MANDATE_STORE_BYTES)}{"v":1,"mandates":[]}`,
    ]) {
      expect(parseMandateStore(bad).ok, bad.slice(0, 50)).toBe(false);
    }
    expect(parseMandateStore(text(Array.from({ length: MAX_MANDATES }, (_, i) => ({ credential: cred(i) })))).ok).toBe(true);
  });
});

describe('readMandateStore', () => {
  it('reads a missing file as an empty store and a valid file as its credentials', async () => {
    const fs = createMemoryPayFs();
    expect(await readMandateStore(fs, STORE)).toEqual({ ok: true, credentials: [] });
    fs.seed(FILE, serializeMandateStore([cred(1)]));
    expect(await readMandateStore(fs, STORE)).toEqual({ ok: true, credentials: [cred(1)] });
  });

  it('fails on a damaged or unreadable file', async () => {
    const fs = createMemoryPayFs();
    fs.seed(FILE, '{"v":1,"mandates":"x"}');
    expect(await readMandateStore(fs, STORE)).toEqual({ ok: false, code: 'mandate_store_unreadable' });
    fs.seed(FILE, serializeMandateStore([cred(1)]));
    fs.failWhen((op) => op === 'read');
    expect(await readMandateStore(fs, STORE)).toEqual({ ok: false, code: 'mandate_store_unreadable' });
  });
});

describe('addMandate', () => {
  it('adds a credential with mode 0600 and does not add the same one twice', async () => {
    const fs = createMemoryPayFs();
    expect(await addMandate(fs, STORE, cred(1))).toEqual({ ok: true, added: true });
    expect(await addMandate(fs, STORE, cred(1))).toEqual({ ok: true, added: false });
    expect(await addMandate(fs, STORE, cred(2))).toEqual({ ok: true, added: true });
    expect(parseMandateStore(fs.text(FILE) ?? '')).toEqual({ ok: true, credentials: [cred(1), cred(2)] });
    expect(fs.files.get(FILE)?.mode).toBe(0o600);
  });

  it('refuses the 17th mandate and a credential that is not credential text', async () => {
    const fs = createMemoryPayFs();
    for (let i = 0; i < MAX_MANDATES; i += 1) expect((await addMandate(fs, STORE, cred(i))).ok).toBe(true);
    const before = fs.text(FILE);
    expect(await addMandate(fs, STORE, cred(99))).toEqual({ ok: false, code: 'mandate_store_full' });
    expect(await addMandate(fs, STORE, 'has space')).toEqual({ ok: false, code: 'mandate_store_full' });
    expect(fs.text(FILE)).toBe(before);
  });

  it('refuses a mandate that would pass 64 KiB', async () => {
    const fs = createMemoryPayFs();
    const big = (n: number): string => `${'a'.repeat(MAX_CREDENTIAL_LENGTH - 10)}${String(n).padStart(10, '0')}`;
    let added = 0;
    for (let i = 0; i < MAX_MANDATES; i += 1) {
      const result = await addMandate(fs, STORE, big(i));
      if (result.ok) added += 1;
      else expect(result.code).toBe('mandate_store_full');
    }
    expect(added).toBeLessThan(MAX_MANDATES);
    expect(Buffer.byteLength(fs.text(FILE) ?? '', 'utf8')).toBeLessThanOrEqual(MAX_MANDATE_STORE_BYTES);
  });

  it('leaves a damaged store as it is', async () => {
    const fs = createMemoryPayFs();
    fs.seed(FILE, 'garbage');
    expect(await addMandate(fs, STORE, cred(1))).toEqual({ ok: false, code: 'mandate_store_unreadable' });
    expect(fs.text(FILE)).toBe('garbage');
  });

  it('reports a failed write', async () => {
    const fs = createMemoryPayFs();
    fs.failWhen((op) => op === 'write');
    expect(await addMandate(fs, STORE, cred(1))).toEqual({ ok: false, code: 'mandate_store_unreadable' });
    expect(fs.files.has(FILE)).toBe(false);
  });
});
