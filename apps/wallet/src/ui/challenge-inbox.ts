import { useSyncExternalStore } from 'react';
import { parseChallenge, type PendingChallenge } from '../flows/challenge.js';

/** Values a challenge may provide for the mandate form. Missing values stay empty in the form. */
export interface MandatePrefill {
  action?: string;
  counterparty?: string;
  maxDurationMinutes?: number;
  notBefore?: number;
  notAfter?: number;
}

/** A validated challenge plus the context the decision screen shows. */
export interface IncomingChallenge {
  challenge: PendingChallenge;
  /** The action the agent wants to do. */
  action?: string;
  /** The requesting agent. Required when a mandate is requested. */
  agentDid?: string;
  /** Present when the challenge requests a mandate. */
  mandate?: MandatePrefill;
  /** Present when the challenge came from a Relay: where to fetch it from and post the response to. */
  relay?: { origin: string; id: string };
}

let items: readonly IncomingChallenge[] = [];
const listeners = new Set<() => void>();

const emit = (): void => {
  for (const l of listeners) l();
};

/**
 * Hands a challenge from a QR code, link or channel to the approvals screen.
 * Returns false (and lists nothing) for a malformed challenge or a mandate request without an agent.
 */
export function addIncomingChallenge(raw: {
  challenge: unknown;
  action?: string;
  agentDid?: string;
  mandate?: MandatePrefill;
  relay?: { origin: string; id: string };
}): boolean {
  const challenge = parseChallenge(raw.challenge);
  if (challenge === undefined) return false;
  if (raw.mandate !== undefined && (raw.agentDid === undefined || raw.agentDid === '')) return false;
  if (items.some((i) => i.challenge.nonce === challenge.nonce)) return true;
  const item: IncomingChallenge = { challenge };
  if (raw.action !== undefined) item.action = raw.action;
  if (raw.agentDid !== undefined) item.agentDid = raw.agentDid;
  if (raw.mandate !== undefined) item.mandate = raw.mandate;
  if (raw.relay !== undefined) item.relay = { origin: raw.relay.origin, id: raw.relay.id };
  items = [...items, item];
  emit();
  return true;
}

export function removeIncomingChallenge(nonce: string): void {
  const next = items.filter((i) => i.challenge.nonce !== nonce);
  if (next.length === items.length) return;
  items = next;
  emit();
}

export function clearIncomingChallenges(): void {
  items = [];
  emit();
}

export function listIncomingChallenges(): readonly IncomingChallenge[] {
  return items;
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useIncomingChallenges(): readonly IncomingChallenge[] {
  return useSyncExternalStore(subscribe, listIncomingChallenges, listIncomingChallenges);
}
