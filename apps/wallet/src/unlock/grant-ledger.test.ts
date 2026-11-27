import { describe, expect, it } from 'vitest';
import { GrantLedger, type Grant } from './grant-ledger.js';

describe('GrantLedger', () => {
  it('allows each step once, in order, then reports consumed', () => {
    const l = new GrantLedger();
    const g = l.mint(['challenge', 'mandate'], 1000);
    expect(Object.isFrozen(g)).toBe(true);
    expect(l.take(g, 'challenge', 1001).ok).toBe(true);
    expect(l.take(g, 'mandate', 1002).ok).toBe(true);
    expect(l.take(g, 'mandate', 1003)).toEqual({ ok: false, reason: 'consumed' });
  });

  it('spends the mandate then revocation-list pair in order, and rejects the wrong order', () => {
    const l = new GrantLedger();
    const g = l.mint(['mandate', 'revocation-list'], 1000);
    expect(l.take(g, 'mandate', 1001).ok).toBe(true);
    expect(l.take(g, 'revocation-list', 1002).ok).toBe(true);
    expect(l.take(g, 'revocation-list', 1003)).toEqual({ ok: false, reason: 'consumed' });
    const h = l.mint(['mandate', 'revocation-list'], 1000);
    expect(l.take(h, 'revocation-list', 1001)).toEqual({ ok: false, reason: 'wrong_step' });
  });

  it('rejects a repeat, a skip and another purpose with wrong_step, and drops the key', () => {
    const l = new GrantLedger();
    const g = l.mint(['challenge', 'mandate'], 0);
    expect(l.take(g, 'mandate', 1)).toEqual({ ok: false, reason: 'wrong_step' });
    expect(l.take(g, 'challenge', 2)).toEqual({ ok: false, reason: 'consumed' });
    const h = l.mint(['proof'], 0);
    expect(l.take(h, 'binding', 1)).toEqual({ ok: false, reason: 'wrong_step' });
  });

  it('expires 60 s after issuedAt', () => {
    const l = new GrantLedger();
    const g = l.mint(['proof'], 1000);
    expect(l.take(g, 'proof', 61_000)).toEqual({ ok: false, reason: 'expired' });
    const h = l.mint(['proof'], 1000);
    expect(l.take(h, 'proof', 60_999).ok).toBe(true);
  });

  it('returns unknown for grants it did not mint, including forged copies', () => {
    const l = new GrantLedger();
    const other: Grant = new GrantLedger().mint(['proof'], 0);
    expect(l.take(other, 'proof', 1)).toEqual({ ok: false, reason: 'unknown' });
    const g = l.mint(['proof'], 0);
    expect(l.take({ ...g }, 'proof', 1)).toEqual({ ok: false, reason: 'unknown' });
  });

  it('hands out the key while the grant lives and nothing after release', async () => {
    const l = new GrantLedger();
    const key = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const g = l.mint(['proof'], 0, key.privateKey);
    const r = l.take(g, 'proof', 1);
    expect(r.ok && r.key).toBe(key.privateKey);
    const h = l.mint(['proof'], 0, key.privateKey);
    l.release(h);
    expect(l.take(h, 'proof', 1)).toEqual({ ok: false, reason: 'consumed' });
  });
});
