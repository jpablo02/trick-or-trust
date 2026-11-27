// Mandate selection (Requirements 8.13, 8.14). Pure and total.
import { PAYMENT_ACTION, type PaymentMandateLimits } from '@trick-or-trust/seal';

/** A stored mandate that passed every check at decision time. Built by `verifyStoredMandates`. */
export interface VerifiedMandate {
  /** The credential id (`jti`). */
  readonly id: string;
  /** Issued-at, epoch seconds. */
  readonly iat: number;
  /** Expiry, epoch seconds. */
  readonly exp: number;
  readonly limits: PaymentMandateLimits;
}

function usable(candidate: unknown, origin: string): candidate is VerifiedMandate {
  if (typeof candidate !== 'object' || candidate === null) return false;
  const { id, iat, limits } = candidate as Partial<VerifiedMandate>;
  if (typeof id !== 'string' || typeof iat !== 'number' || !Number.isFinite(iat)) return false;
  if (typeof limits !== 'object' || limits === null) return false;
  return limits.action === PAYMENT_ACTION && limits.counterparty === origin;
}

/** Code-unit order, the same as the Seal's revocation list. */
function before(a: string, b: string): boolean {
  return a < b;
}

/**
 * Among the payment mandates whose `counterparty` is exactly `origin`, the one with the latest `iat`;
 * a tie goes to the smallest id. The result does not depend on the order of `candidates`.
 */
export function selectMandate(candidates: readonly VerifiedMandate[], origin: string): VerifiedMandate | undefined {
  try {
    if (!Array.isArray(candidates) || typeof origin !== 'string') return undefined;
    let best: VerifiedMandate | undefined;
    for (const candidate of candidates as readonly unknown[]) {
      if (!usable(candidate, origin)) continue;
      if (best === undefined || candidate.iat > best.iat || (candidate.iat === best.iat && before(candidate.id, best.id))) {
        best = candidate;
      }
    }
    return best;
  } catch {
    return undefined;
  }
}
