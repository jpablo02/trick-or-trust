import type { PurposeInspection } from '@trick-or-trust/guard/wire';
import { isRetryable } from '../flows/relay.js';
import type { RelayErrorCode } from '../flows/relay.js';

/** Pure gate for the Approve and Deny buttons (Requirements 4.6, 4.7, 4.11, 4.12, 7.10, 7.13, 7.15, 7.16). */

export interface GateInput {
  readonly inspection: PurposeInspection;
  /** The checkbox. Read only here: never sent to the Seal or the Relay. */
  readonly acknowledged: boolean;
  /** Audience is a valid did:jwk and its fingerprint is ready. */
  readonly audienceKnown: boolean;
  readonly expired: boolean;
  readonly decided: boolean;
  /** A sign or deny flow is running. */
  readonly busy: boolean;
  /** False for a payment purpose that is not on the test network or not test USDC. Absent means true. */
  readonly paymentAllowed?: boolean;
}

export const needsAcknowledgement = (i: PurposeInspection): boolean => i.shortened || i.hiddenFound || i.redactedFound;

export function canApprove(g: GateInput): boolean {
  return (
    g.audienceKnown &&
    !g.expired &&
    !g.decided &&
    !g.busy &&
    g.paymentAllowed !== false &&
    (!needsAcknowledgement(g.inspection) || g.acknowledged)
  );
}

export function canDeny(g: Pick<GateInput, 'expired' | 'decided' | 'busy'>): boolean {
  return !g.expired && !g.decided && !g.busy;
}

export type DeliveryView =
  | { kind: 'not_found' } // message guardUi.notFound, no Retry
  | { kind: 'expired' } // message guardUi.expired, no Retry
  | { kind: 'retryable' } // message "not delivered" or "unreachable", Retry shown
  | { kind: 'not_delivered' }; // message "not delivered", no Retry

/** Decides what the screen shows after a failed post. Pure and total. */
export function deliveryView(code: RelayErrorCode, now: number, expiresAt: number): DeliveryView {
  if (code === 'not_found') return { kind: 'not_found' };
  if (isRetryable(code)) return now >= expiresAt ? { kind: 'expired' } : { kind: 'retryable' };
  return { kind: 'not_delivered' };
}
