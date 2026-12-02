import { useEffect, useState } from 'react';
import type { AppServices } from '../app-context.js';
import { isExpired } from '../flows/challenge.js';
import type { KeyStore } from '../store/types.js';
import { useIncomingChallenges, type IncomingChallenge } from './challenge-inbox.js';

/**
 * Nonces of the listed requests the store has already decided (approved, denied or expired). A decision
 * is only recorded against a stored challenge, so a listed request with no stored record is still waiting.
 * A read that fails leaves the request counted, so a store error never hides a pending request.
 */
export async function decidedNonces(
  store: Pick<KeyStore, 'getChallenge'>,
  nonces: readonly string[],
): Promise<ReadonlySet<string>> {
  const records = await Promise.all(
    nonces.map(async (nonce) => {
      try {
        return { nonce, record: await store.getChallenge(nonce) };
      } catch {
        return { nonce, record: undefined };
      }
    }),
  );
  return new Set(
    records.filter((r) => r.record !== undefined && r.record.state !== 'pending').map((r) => r.nonce),
  );
}

export interface WaitingRequests {
  /** Requests the Owner still has to answer: listed, not expired, not decided in the store. */
  readonly waiting: readonly IncomingChallenge[];
  /** False until the first read of the store decisions has finished. */
  readonly loaded: boolean;
}

/**
 * The requests waiting for the Owner. Home and the Requests tab badge both read it, so they always agree. The list
 * is re-checked each second while requests are listed, so a request that expires leaves the count by itself.
 */
export function useWaitingRequests(services: Pick<AppServices, 'store' | 'clock'>): WaitingRequests {
  const incoming = useIncomingChallenges();
  const [, setTick] = useState(0);

  useEffect(() => {
    if (incoming.length === 0) return undefined;
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [incoming.length]);

  // Which listed requests the store has already decided. Undefined until the first read finishes.
  const [decided, setDecided] = useState<ReadonlySet<string> | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void decidedNonces(services.store, incoming.map((i) => i.challenge.nonce)).then((set) => {
      if (live) setDecided(set);
    });
    return () => {
      live = false;
    };
  }, [services, incoming]);

  const now = services.clock();
  const waiting = incoming.filter(
    (i) => !isExpired(i.challenge, now) && !(decided?.has(i.challenge.nonce) ?? false),
  );
  return { waiting, loaded: decided !== undefined };
}
