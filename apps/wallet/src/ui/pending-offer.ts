import { OFFER_SCHEME } from '../flows/offer.js';

/** Raw offer text handed from the scan, paste or launch handler to the offer review screen. */
let pending: string | undefined;

export function setPendingOffer(raw: string): void {
  pending = raw;
}

export function peekPendingOffer(): string | undefined {
  return pending;
}

export function clearPendingOffer(): void {
  pending = undefined;
}

/** Set when an issuance succeeds. The review screen then shows the result, even after the offer was consumed. */
let issued = false;

export function markOfferIssued(): void {
  issued = true;
}

export function offerWasIssued(): boolean {
  return issued;
}

/**
 * Call once at startup. When the app was launched by an `openid-credential-offer://` link,
 * stores the offer, removes it from the visible URL and points the router at the offer screen.
 */
export function captureLaunchOffer(loc: Location = window.location, hist: History = window.history): boolean {
  const raw = readLaunchOffer(loc.search);
  if (raw === undefined) return false;
  setPendingOffer(raw);
  hist.replaceState(null, '', `${loc.pathname}#/offer`);
  return true;
}

/**
 * Reads an offer from a launch URL (Requirement 5.3). Accepts a protocol-handler launch
 * (`/?offer=<openid-credential-offer://...>`) and a direct `?credential_offer=<json>` query.
 */
export function readLaunchOffer(search: string): string | undefined {
  const params = new URLSearchParams(search);
  const offer = params.get('offer');
  if (offer !== null && offer.toLowerCase().startsWith(OFFER_SCHEME)) return offer;
  const direct = params.get('credential_offer');
  if (direct !== null) return `${OFFER_SCHEME}?credential_offer=${encodeURIComponent(direct)}`;
  return undefined;
}
