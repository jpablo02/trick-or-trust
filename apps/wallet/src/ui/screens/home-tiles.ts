// Derives the two Home tiles (wallet-ghost-polish 8.3) from the bindings, mandates and revocation list
// that the Agents screen already reads. Uses the same "active" rule (credentialStatus) and the same
// newest-first grouping (groupBindingsByAgent). Pure: no store, no clock read, no network.
import { isPaymentLimits, type Did, type MandateLimits, type RevocationList } from '@trick-or-trust/seal';
import { credentialStatus } from '../../flows/revocation.js';
import { groupBindingsByAgent } from './agents-grouping.js';

export interface TileBinding {
  id: string;
  agentDid: Did;
  expiresAt: number;
  createdAt: number;
}

export interface TileMandate extends TileBinding {
  limits: MandateLimits;
}

export interface HomeTilesInput {
  bindings: readonly TileBinding[];
  mandates: readonly TileMandate[];
  list: RevocationList;
  now: number;
}

export interface PaymentTile {
  /** The agent whose active payment mandate this is, and so whose pocket is shown. */
  agentDid: Did;
  /** The payer address of the mandate: the address the agent pays from. */
  payer: string;
  /** Daily maximum in integer USDC base units (6 decimals). */
  maxAmountPerDay: number;
  /** Per-payment maximum in integer USDC base units (6 decimals). */
  maxAmountPerPayment: number;
}

export type HomeTiles =
  | { state: 'unknown' }
  | {
      state: 'ready';
      /** Agents with at least one active binding. */
      agentCount: number;
      /** The agent whose newest active binding is the newest one, or undefined when no agent is active. */
      newestAgent: Did | undefined;
      /** The newest active payment mandate of a connected agent, or undefined when there is none. */
      payment: PaymentTile | undefined;
    };

/** Tiles for a list that cannot be read. Nothing can be called active, so both tiles say "open Agents". */
export const UNKNOWN_HOME_TILES: HomeTiles = { state: 'unknown' };

/**
 * The short fingerprint shown on the Agents tile: the first two of the hyphen-separated groups that
 * `ownerFingerprint` returns. For example "DCF9-8ADD-1234-ABCD" becomes "DCF9-8ADD".
 */
export function shortFingerprint(fingerprint: string): string {
  return fingerprint.split('-').slice(0, 2).join('-');
}

export function computeHomeTiles(input: HomeTilesInput): HomeTiles {
  const { bindings, mandates, list, now } = input;
  const activeBindings = bindings.filter((b) => credentialStatus(list, b, now) === 'active');
  const groups = groupBindingsByAgent(activeBindings);

  let newestAgent: Did | undefined;
  let newestAt = Number.NEGATIVE_INFINITY;
  for (const [agentDid, group] of groups) {
    if (group.newest.createdAt > newestAt) {
      newestAt = group.newest.createdAt;
      newestAgent = agentDid;
    }
  }

  // Same order as the Agents screen: createdAt descending, then id ascending.
  let best: { createdAt: number; id: string; payment: PaymentTile } | undefined;
  for (const mandate of mandates) {
    if (!groups.has(mandate.agentDid)) continue;
    const limits = mandate.limits;
    if (!isPaymentLimits(limits)) continue;
    if (credentialStatus(list, mandate, now) !== 'active') continue;
    const newer =
      best === undefined ||
      mandate.createdAt > best.createdAt ||
      (mandate.createdAt === best.createdAt && mandate.id < best.id);
    if (newer) {
      const payment: PaymentTile = {
        agentDid: mandate.agentDid,
        payer: limits.payerAddress,
        maxAmountPerDay: limits.maxAmountPerDay,
        maxAmountPerPayment: limits.maxAmountPerPayment,
      };
      best = { createdAt: mandate.createdAt, id: mandate.id, payment };
    }
  }

  return {
    state: 'ready',
    agentCount: groups.size,
    newestAgent,
    payment: best?.payment,
  };
}
