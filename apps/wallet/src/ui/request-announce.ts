import { useEffect } from 'react';
import { parseApprovalLink } from '@trick-or-trust/guard/wire';
import type { AppServices } from '../app-context.js';
import { receiveChallenge } from '../flows/challenge.js';
import { fetchRelayChallenge } from '../flows/relay.js';
import { addIncomingChallenge } from './challenge-inbox.js';

/** The message the service worker posts to open Wallet windows when a request arrives (`push-sw.js`). */
export const REQUEST_MESSAGE = 'ttt:request';

export type AnnounceOutcome = 'listed' | 'skipped';

/**
 * Registers a request that a push announced. The link is the approval link an Owner opens, so the challenge is
 * fetched from the Relay and recorded as pending with the same checks as the approval route. Then it is listed, which
 * is what Home and Requests read. Nothing is signed or sent. A bad link, an unreachable Relay, an expired request or
 * a request that is already decided is skipped. Listing the same request twice lists it once.
 */
export async function registerPushedRequest(
  url: unknown,
  deps: Pick<AppServices, 'fetch' | 'clock' | 'store'>,
): Promise<AnnounceOutcome> {
  if (typeof url !== 'string') return 'skipped';
  const link = parseApprovalLink(url);
  if (!link.ok) return 'skipped';
  const fetched = await fetchRelayChallenge(deps.fetch, link.value.relay, link.value.id);
  if (!fetched.ok) return 'skipped';
  const received = await receiveChallenge(fetched.value, deps);
  if (!received.ok) return 'skipped';
  const listed = addIncomingChallenge({
    challenge: received.value,
    relay: { origin: link.value.relay, id: link.value.id },
  });
  return listed ? 'listed' : 'skipped';
}

/**
 * Listens for the messages the service worker posts when a request arrives, so a request is registered on any screen
 * of an open Wallet. Only a message of the request type with a URL is used; the URL is checked again when it is parsed.
 */
export function useRequestAnnouncements(services: AppServices): void {
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return undefined;
    const container = navigator.serviceWorker;
    const onMessage = (event: Event): void => {
      const data: unknown = (event as MessageEvent<unknown>).data;
      if (typeof data !== 'object' || data === null) return;
      const message = data as { type?: unknown; url?: unknown };
      if (message.type !== REQUEST_MESSAGE) return;
      void registerPushedRequest(message.url, services).catch((): AnnounceOutcome => 'skipped');
    };
    container.addEventListener('message', onMessage);
    return () => container.removeEventListener('message', onMessage);
  }, [services]);
}
