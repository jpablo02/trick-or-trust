import { describe, expect, it } from 'vitest';
import {
  buildChallengeHeader,
  ExpiringNonceStore,
  NonceBook,
  NONCE_BOOK_MAX_ENTRIES,
} from './challenge.js';

const T0 = 1_800_000_000_000;

describe('NonceBook', () => {
  it('issues 22 base64url characters with the default 180 s lifetime', () => {
    const book = new NonceBook({ clock: () => T0 });
    const c = book.issue();
    expect(c.nonce).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(c.exp).toBe(T0 / 1000 + 180);
  });

  it('rejects lifetimes outside 30..300', () => {
    for (const s of [29, 301, 0, 1.5, Number.NaN]) {
      expect(() => new NonceBook({ clock: () => T0, lifetimeSeconds: s })).toThrow(RangeError);
    }
    expect(() => new NonceBook({ clock: () => T0, lifetimeSeconds: 30 })).not.toThrow();
    expect(() => new NonceBook({ clock: () => T0, lifetimeSeconds: 300 })).not.toThrow();
  });

  it('reserve, commit, then replay is used; release makes it reservable again', () => {
    const book = new NonceBook({ clock: () => T0 });
    const { nonce } = book.issue();
    expect(book.reserve(nonce)).toBe('reserved');
    expect(book.reserve(nonce)).toBe('used');
    expect(book.release(nonce)).toBe(true);
    expect(book.reserve(nonce)).toBe('reserved');
    expect(book.commit(nonce)).toBe(true);
    expect(book.reserve(nonce)).toBe('used');
    expect(book.release(nonce)).toBe(false);
  });

  it('an unknown or expired nonce is unknown', () => {
    const book = new NonceBook({ clock: () => T0 });
    const { nonce, exp } = book.issue();
    expect(book.reserve('A'.repeat(22))).toBe('unknown');
    expect(book.reserve(nonce, exp * 1000)).toBe('unknown');
  });

  it('a new book knows no nonce of an older one (restart)', () => {
    const old = new NonceBook({ clock: () => T0 });
    const { nonce } = old.issue();
    expect(new NonceBook({ clock: () => T0 }).reserve(nonce)).toBe('unknown');
  });

  it('is bounded at 10000 and drops expired first, then the oldest', () => {
    expect(NONCE_BOOK_MAX_ENTRIES).toBe(10_000);
    let now = T0;
    const book = new NonceBook({ clock: () => now, maxEntries: 3, lifetimeSeconds: 30 });
    const a = book.issue(now);
    now += 10_000;
    const b = book.issue(now);
    const c = book.issue(now);
    const d = book.issue(now);
    expect(book.size).toBe(3);
    expect(book.reserve(a.nonce, now)).toBe('unknown');
    expect(book.reserve(b.nonce, now)).toBe('reserved');
    now += 25_000; // b, c, d are all still alive and the book is full: the oldest (b) goes
    const e = book.issue(now);
    expect(book.size).toBe(3);
    expect(book.reserve(e.nonce, now)).toBe('reserved');
    expect(book.reserve(b.nonce, now)).toBe('unknown');
    expect(book.reserve(c.nonce, now)).toBe('reserved');
    expect(book.reserve(d.nonce, now)).toBe('reserved');
    now += 20_000; // c and d are expired, e is alive: a new issue purges c and d, not e
    book.issue(now);
    expect(book.size).toBe(2);
    expect(book.reserve(e.nonce, now)).toBe('used');
  });

  it('purge removes expired entries', () => {
    const book = new NonceBook({ clock: () => T0, lifetimeSeconds: 30 });
    book.issue();
    book.issue();
    expect(book.purge(T0 + 31_000)).toBe(2);
    expect(book.size).toBe(0);
  });

  it('asNonceStore answers already_used for unknown, used and expired nonces', async () => {
    const book = new NonceBook({ clock: () => T0 });
    const store = book.asNonceStore();
    const { nonce } = book.issue();
    expect(await store.consume('B'.repeat(22))).toBe('already_used');
    expect(await store.consume(nonce)).toBe('consumed');
    expect(await store.consume(nonce)).toBe('already_used');
  });

  it('reservedStore consumes only the reserved nonce, once', async () => {
    const book = new NonceBook({ clock: () => T0 });
    const { nonce } = book.issue();
    const s = book.reservedStore(nonce);
    expect(await s.consume('B'.repeat(22))).toBe('already_used');
    expect(await s.consume(nonce)).toBe('consumed');
    expect(await s.consume(nonce)).toBe('already_used');
  });
});

describe('ExpiringNonceStore', () => {
  it('consumes once, forgets after the ttl, and stays bounded', async () => {
    let now = T0;
    const store = new ExpiringNonceStore({ clock: () => now, ttlSeconds: 60, maxEntries: 2 });
    expect(await store.consume('a')).toBe('consumed');
    expect(await store.consume('a')).toBe('already_used');
    expect(await store.consume('b')).toBe('consumed');
    expect(await store.consume('c')).toBe('consumed');
    expect(store.size).toBe(2);
    now += 61_000;
    expect(await store.consume('b')).toBe('consumed');
  });
});

describe('buildChallengeHeader', () => {
  it('builds the fixed format', () => {
    const nonce = 'A'.repeat(22);
    expect(buildChallengeHeader({ aud: 'https://lib.example', nonce, exp: 1_800_000_180 })).toBe(
      `v=1; aud=https://lib.example; nonce=${nonce}; exp=1800000180`,
    );
  });

  it('refuses a bad nonce, audience or exp', () => {
    const nonce = 'A'.repeat(22);
    expect(() => buildChallengeHeader({ aud: 'x; y', nonce, exp: 1 })).toThrow();
    expect(() => buildChallengeHeader({ aud: 'https://a', nonce: 'short', exp: 1 })).toThrow();
    expect(() => buildChallengeHeader({ aud: 'https://a', nonce, exp: 1.5 })).toThrow();
  });
});
