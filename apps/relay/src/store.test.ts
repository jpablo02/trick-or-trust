import { describe, expect, it } from 'vitest';
import type { Challenge } from '@trick-or-trust/seal';
import { checkPairing, createStore, isWellFormedId, pollOutcome } from './store.js';

const T0 = 1_000_000;
let counter = 0;
const random = (n: number): Uint8Array => {
  counter += 1;
  return new Uint8Array(n).fill(counter % 256);
};

function challenge(expiresAt: number): Challenge {
  return { expiresAt } as Challenge;
}

describe('store', () => {
  it('creates 43-character base64url ids', () => {
    const s = createStore(random);
    const id = s.addChallenge(challenge(T0 + 100_000), T0);
    expect(id).toHaveLength(43);
    expect(isWellFormedId(id)).toBe(true);
    expect(isWellFormedId(s.addBinding('did:jwk:x', 'p', T0))).toBe(true);
  });

  it('treats expired entries as absent even before purge', () => {
    const s = createStore(random);
    const id = s.addChallenge(challenge(T0 + 10_000), T0);
    expect(s.getChallenge(id, T0 + 9_999)).toBeDefined();
    expect(s.getChallenge(id, T0 + 10_000)).toBeUndefined();
    expect(s.challenges.has(id)).toBe(true);
  });

  it('treats entries 300 s old as absent', () => {
    const s = createStore(random);
    const c = s.addChallenge(challenge(T0 + 900_000), T0);
    const b = s.addBinding('did:jwk:x', 'p', T0);
    expect(s.getChallenge(c, T0 + 299_999)).toBeDefined();
    expect(s.getChallenge(c, T0 + 300_000)).toBeUndefined();
    expect(s.getBinding(b, T0 + 299_999)).toBeDefined();
    expect(s.getBinding(b, T0 + 300_000)).toBeUndefined();
  });

  it('purge removes expired and old entries and stale rate counters', () => {
    const s = createStore(random);
    const expired = s.addChallenge(challenge(T0 + 1_000), T0);
    const old = s.addChallenge(challenge(T0 + 900_000), T0);
    const fresh = s.addChallenge(challenge(T0 + 900_000), T0 + 200_000);
    const oldBinding = s.addBinding('d', 'p', T0);
    const freshBinding = s.addBinding('d', 'p', T0 + 200_000);
    s.rateCounters.set('a', { count: 1, windowStart: T0 });
    s.rateCounters.set('b', { count: 1, windowStart: T0 + 200_000 });
    s.purge(T0 + 300_000);
    expect([...s.challenges.keys()]).toEqual([fresh]);
    expect(s.challenges.has(expired)).toBe(false);
    expect(s.challenges.has(old)).toBe(false);
    expect(s.bindings.has(oldBinding)).toBe(false);
    expect(s.bindings.has(freshBinding)).toBe(true);
    expect([...s.rateCounters.keys()]).toEqual(['b']);
  });
});

describe('pollOutcome', () => {
  const live = { challenge: challenge(T0 + 10_000), createdAt: T0 };
  it('returns unknown for no entry or delivered entry', () => {
    expect(pollOutcome(undefined, T0)).toBe('unknown');
    expect(pollOutcome({ ...live, response: 'j', delivered: true }, T0)).toBe('unknown');
  });
  it('returns wait for a live unanswered entry', () => {
    expect(pollOutcome(live, T0 + 1)).toBe('wait');
  });
  it('returns delivered when a response is stored', () => {
    expect(pollOutcome({ ...live, response: 'j' }, T0 + 1)).toBe('delivered');
  });
  it('returns expired after expiry', () => {
    expect(pollOutcome(live, T0 + 10_000)).toBe('expired');
  });
});

describe('checkPairing', () => {
  const code = 'A'.repeat(43);
  const offer = { pairingCode: code };
  it('accepts the exact code', () => {
    expect(checkPairing(offer, code)).toBe(true);
  });
  it('rejects wrong, missing, malformed or absent offer', () => {
    expect(checkPairing(offer, 'B'.repeat(43))).toBe(false);
    expect(checkPairing(offer, undefined)).toBe(false);
    expect(checkPairing(offer, null)).toBe(false);
    expect(checkPairing(offer, '')).toBe(false);
    expect(checkPairing(offer, code + 'A')).toBe(false);
    expect(checkPairing(offer, 'A'.repeat(42) + '=')).toBe(false);
    expect(checkPairing(undefined, code)).toBe(false);
  });
});
