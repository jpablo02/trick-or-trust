import { buildApprovalLink } from '@trick-or-trust/guard/wire';
import type { IncomingChallenge } from './challenge-inbox.js';
import { routeHash } from './router.js';

/**
 * Hash that opens a listed request. A request that came through a Relay opens the approval route, which fetches
 * it again. A request from a QR code or channel has no approval link, so the hash is the Requests tab.
 * Shared by the Home Review button and the Requests cards (Open).
 */
export function reviewHash(item: IncomingChallenge): string {
  if (item.relay === undefined) return routeHash('challenges');
  const link = buildApprovalLink(window.location.href, { relay: item.relay.origin, id: item.relay.id });
  return new URL(link).hash;
}
