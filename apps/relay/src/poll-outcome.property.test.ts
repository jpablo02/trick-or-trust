import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { ENTRY_LIFETIME_MS } from './constants.js';
import { pollOutcome, type ChallengeEntry, type PollOutcome } from './store.js';

// Feature: guard, Property 5: Poll outcome is a pure function of entry state and time
// **Validates: Requirements 4.1, 4.5, 4.6**

const entryArb = fc.record({
  createdAt: fc.integer({ min: 0, max: 1_000_000_000 }),
  /** Challenge lifetime from creation, below, at and beyond the 300 s cap. */
  ttlMs: fc.integer({ min: 1, max: 3 * ENTRY_LIFETIME_MS }),
  answered: fc.boolean(),
  delivered: fc.boolean(),
  /** Offset of "now" from creation: before, at and after expiry. */
  offsetMs: fc.integer({ min: -1000, max: 4 * ENTRY_LIFETIME_MS }),
});

function build(s: { createdAt: number; ttlMs: number; answered: boolean; delivered: boolean; offsetMs: number }): { entry: ChallengeEntry; now: number } {
  const entry: ChallengeEntry = {
    challenge: { nonce: 'n', audience: 'did:jwk:agent', purpose: 'run: ls', expiresAt: s.createdAt + s.ttlMs },
    createdAt: s.createdAt,
    ...(s.answered ? { response: 'a.b.c' } : {}),
    ...(s.delivered ? { delivered: true } : {}),
  };
  return { entry, now: s.createdAt + s.offsetMs };
}

function expected(entry: ChallengeEntry, now: number): PollOutcome {
  if (entry.delivered === true) return 'unknown';
  if (now >= entry.challenge.expiresAt || now - entry.createdAt >= ENTRY_LIFETIME_MS) return 'expired';
  return entry.response !== undefined ? 'delivered' : 'wait';
}

describe('pollOutcome (Property 5)', () => {
  it('absent entry is always unknown', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 2_000_000_000 }), (now) => {
        expect(pollOutcome(undefined, now)).toBe('unknown');
      }),
      { numRuns: 100 },
    );
  });

  it('follows unknown, expired, delivered, wait from entry state and time alone', () => {
    fc.assert(
      fc.property(entryArb, (s) => {
        const { entry, now } = build(s);
        const before = JSON.stringify(entry);
        const out = pollOutcome(entry, now);
        expect(out).toBe(expected(entry, now));
        // Pure: same inputs give the same answer and the entry is not modified.
        expect(pollOutcome(entry, now)).toBe(out);
        expect(JSON.stringify(entry)).toBe(before);
      }),
      { numRuns: 200 },
    );
  });

  it('answered and unexpired is delivered; at or after expiresAt is expired; unanswered unexpired is wait', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000_000 }),
        fc.integer({ min: 2, max: ENTRY_LIFETIME_MS }),
        fc.boolean(),
        fc.integer({ min: 0, max: ENTRY_LIFETIME_MS }),
        (createdAt, ttlMs, answered, pastMs) => {
          const expiresAt = createdAt + ttlMs;
          const entry: ChallengeEntry = {
            challenge: { nonce: 'n', audience: 'a', purpose: 'p', expiresAt },
            createdAt,
            ...(answered ? { response: 'a.b.c' } : {}),
          };
          expect(pollOutcome(entry, expiresAt - 1)).toBe(answered ? 'delivered' : 'wait');
          expect(pollOutcome(entry, expiresAt)).toBe('expired');
          expect(pollOutcome(entry, expiresAt + pastMs)).toBe('expired');
        },
      ),
      { numRuns: 100 },
    );
  });
});
