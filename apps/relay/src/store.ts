import { timingSafeEqual } from 'node:crypto';
import type { Challenge } from '@trick-or-trust/seal';
import { ENTRY_LIFETIME_MS } from './constants.js';
import type { Random } from './deps.js';

export interface ChallengeEntry {
  challenge: Challenge;
  createdAt: number;
  /** Signed response (JWS), set once by the Wallet. */
  response?: string;
  /** Set when the Guard has fetched the response; the entry is then gone for lookups. */
  delivered?: boolean;
}

export interface BindingEntry {
  agentDid: string;
  pairingCode: string;
  createdAt: number;
  credential?: string;
  delivered?: boolean;
}

/** Fixed-window per-address counter. Purged with the other entries. */
export interface RateCounter {
  count: number;
  windowStart: number;
}

export type PollOutcome = 'delivered' | 'wait' | 'expired' | 'unknown';

const ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function isWellFormedId(value: string): boolean {
  return ID_PATTERN.test(value);
}

/** base64url(random(32)): 43 characters, 256 bits. */
export function newId(random: Random): string {
  return Buffer.from(random(32)).toString('base64url');
}

function challengeExpired(e: ChallengeEntry, now: number): boolean {
  return now >= e.challenge.expiresAt || now - e.createdAt >= ENTRY_LIFETIME_MS;
}

function bindingExpired(e: BindingEntry, now: number): boolean {
  return now - e.createdAt >= ENTRY_LIFETIME_MS;
}

export interface Store {
  readonly challenges: Map<string, ChallengeEntry>;
  readonly bindings: Map<string, BindingEntry>;
  readonly rateCounters: Map<string, RateCounter>;
  addChallenge(challenge: Challenge, now: number): string;
  addBinding(agentDid: string, pairingCode: string, now: number): string;
  getChallenge(id: string, now: number): ChallengeEntry | undefined;
  getBinding(id: string, now: number): BindingEntry | undefined;
  /** Removes expired entries, entries 300 s old or older, and stale rate counters. */
  purge(now: number): void;
}

export function createStore(random: Random): Store {
  const challenges = new Map<string, ChallengeEntry>();
  const bindings = new Map<string, BindingEntry>();
  const rateCounters = new Map<string, RateCounter>();

  function freshId(taken: (id: string) => boolean): string {
    for (;;) {
      const id = newId(random);
      if (!taken(id)) return id;
    }
  }

  return {
    challenges,
    bindings,
    rateCounters,
    addChallenge(challenge, now) {
      const id = freshId((i) => challenges.has(i));
      challenges.set(id, { challenge, createdAt: now });
      return id;
    },
    addBinding(agentDid, pairingCode, now) {
      const id = freshId((i) => bindings.has(i));
      bindings.set(id, { agentDid, pairingCode, createdAt: now });
      return id;
    },
    getChallenge(id, now) {
      const e = challenges.get(id);
      return e && !challengeExpired(e, now) ? e : undefined;
    },
    getBinding(id, now) {
      const e = bindings.get(id);
      return e && !bindingExpired(e, now) ? e : undefined;
    },
    purge(now) {
      for (const [id, e] of challenges) if (challengeExpired(e, now)) challenges.delete(id);
      for (const [id, e] of bindings) if (bindingExpired(e, now)) bindings.delete(id);
      for (const [k, c] of rateCounters) {
        if (now - c.windowStart >= ENTRY_LIFETIME_MS) rateCounters.delete(k);
      }
    },
  };
}

/**
 * What a response poll returns, decided from the stored entry alone.
 * `delivered`: a response is stored and not yet handed over.
 * `wait`: the challenge is live and unanswered.
 * `expired`: the challenge existed but its time is up.
 * `unknown`: no entry, or the response was already delivered.
 */
export function pollOutcome(entry: ChallengeEntry | undefined, now: number): PollOutcome {
  if (entry === undefined || entry.delivered === true) return 'unknown';
  if (challengeExpired(entry, now)) return 'expired';
  return entry.response !== undefined ? 'delivered' : 'wait';
}

const PAIRING_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * True only when the header is a 43-character base64url value equal to the offer's code.
 * A missing offer, missing header or any mismatch gives false (the route answers not_found).
 */
export function checkPairing(
  offer: Pick<BindingEntry, 'pairingCode'> | undefined,
  headerValue: string | null | undefined,
): boolean {
  if (offer === undefined || typeof headerValue !== 'string') return false;
  if (!PAIRING_PATTERN.test(headerValue)) return false;
  const a = Buffer.from(headerValue, 'utf8');
  const b = Buffer.from(offer.pairingCode, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
