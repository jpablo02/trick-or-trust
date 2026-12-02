import { useEffect } from 'react';
import { parseApprovalLink } from '@trick-or-trust/guard/wire';
import type { AppServices } from '../app-context.js';
import { receiveChallenge } from '../flows/challenge.js';
import { fetchRelayChallenge } from '../flows/relay.js';
import { addIncomingChallenge } from './challenge-inbox.js';

/** The message the service worker posts to open Wallet windows when a request arrives (`push-sw.js`). */
export const REQUEST_MESSAGE = 'ttt:request';

/** The message the Wallet sends back to the worker once it has registered the request (`push-sw.js`). */
export const ACK_MESSAGE = 'ttt:request-ack';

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

function isPostable(value: unknown): value is { postMessage: (message: unknown) => void } {
  return typeof value === 'object' && value !== null && typeof (value as { postMessage?: unknown }).postMessage === 'function';
}

/**
 * Sends the acknowledgement to the worker that posted the request. The message event names its sender, which is the
 * worker, so that is the first choice. The controller and the active worker are the fallbacks. A failure to send is
 * ignored: the worker then shows the system notification, which is the safe side.
 */
function acknowledge(source: unknown, container: ServiceWorkerContainer, id: string): void {
  const message = { type: ACK_MESSAGE, id };
  try {
    if (isPostable(source)) {
      source.postMessage(message);
    } else if (container.controller !== null && container.controller !== undefined) {
      container.controller.postMessage(message);
    } else {
      void container.ready
        .then((registration) => registration.active?.postMessage(message))
        .catch(() => undefined);
    }
  } catch {
    // Nothing to answer with. The worker's timeout shows the notification.
  }
}

/**
 * Listens for the messages the service worker posts when a request arrives, so a request is registered on any screen
 * of an open Wallet. Only a message of the request type with a URL is used; the URL is checked again when it is parsed.
 * Once the request is listed, the window acknowledges it to the worker, which then shows no system notification.
 */
export function useRequestAnnouncements(services: AppServices): void {
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return undefined;
    const container = navigator.serviceWorker;
    const onMessage = (event: Event): void => {
      const data: unknown = (event as MessageEvent<unknown>).data;
      if (typeof data !== 'object' || data === null) return;
      const message = data as { type?: unknown; url?: unknown; id?: unknown };
      if (message.type !== REQUEST_MESSAGE) return;
      const source: unknown = (event as MessageEvent<unknown>).source;
      const id = typeof message.id === 'string' ? message.id : undefined;
      void registerPushedRequest(message.url, services)
        .then((outcome) => {
          if (outcome === 'listed' && id !== undefined) acknowledge(source, container, id);
        })
        .catch(() => undefined);
    };
    container.addEventListener('message', onMessage);
    return () => container.removeEventListener('message', onMessage);
  }, [services]);
}
