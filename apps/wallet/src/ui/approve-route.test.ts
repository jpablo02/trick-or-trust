import { afterEach, describe, expect, it } from 'vitest';
import {
  addIncomingChallenge,
  clearIncomingChallenges,
  listIncomingChallenges,
} from './challenge-inbox.js';
import { parseRoute, ROUTES, routeHash } from './router.js';

afterEach(clearIncomingChallenges);

const challenge = (nonce: string) => ({
  nonce,
  audience: 'Clinic',
  purpose: 'Visit',
  expiresAt: Date.now() + 60_000,
});

describe('approve route', () => {
  it('is a known route and survives a query or sub-path', () => {
    expect(ROUTES).toContain('approve');
    expect(parseRoute(routeHash('approve'))).toBe('approve');
    expect(parseRoute('#/approve?r=https%3A%2F%2Frelay.test&id=abc')).toBe('approve');
    expect(parseRoute('#/approve/abc')).toBe('approve');
  });
});

describe('incoming challenge relay field', () => {
  it('keeps the relay origin and id on the listed challenge', () => {
    expect(addIncomingChallenge({ challenge: challenge('n-r1'), relay: { origin: 'https://relay.test', id: 'abc' } })).toBe(true);
    expect(listIncomingChallenges()[0]?.relay).toEqual({ origin: 'https://relay.test', id: 'abc' });
  });

  it('leaves relay undefined when none is given', () => {
    addIncomingChallenge({ challenge: challenge('n-r2') });
    expect(listIncomingChallenges()[0]).not.toHaveProperty('relay');
  });
});
