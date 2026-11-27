// Strict parse of the one payment requirement the x402 client selected (Requirements 9.3, 9.4).
// Pure and total. Anything outside the allow-list is a refusal that never asks the Owner.
import { MAX_PAYMENT_UNITS, PAYMENT_ASSET, PAYMENT_NETWORK } from '@trick-or-trust/seal';

/** The facts of one payment, as they will be signed. `amount` is an integer in USDC base units. */
export interface PaymentRequirement {
  readonly scheme: 'exact';
  readonly network: typeof PAYMENT_NETWORK;
  /** As the seller wrote it; equals `PAYMENT_ASSET` ignoring letter case. */
  readonly asset: string;
  readonly amount: number;
  readonly payTo: string;
}

export type RequirementResult =
  | { readonly ok: true; readonly value: PaymentRequirement }
  | { readonly ok: false; readonly code: 'requirements_unsupported' | 'amount_invalid' };

const AMOUNT = /^[1-9][0-9]{0,9}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const UNSUPPORTED: RequirementResult = { ok: false, code: 'requirements_unsupported' };
const AMOUNT_INVALID: RequirementResult = { ok: false, code: 'amount_invalid' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Checks scheme, network, asset, payTo and amount. The amount must be a decimal string of digits whose value
 * is an integer from 1 to 1000000000. Order: scheme, network, asset, payTo (`requirements_unsupported`), then
 * amount (`amount_invalid`). Never throws.
 */
export function parseRequirement(raw: unknown): RequirementResult {
  try {
    if (!isRecord(raw)) return UNSUPPORTED;
    const { scheme, network, asset, amount, payTo } = raw;
    if (scheme !== 'exact') return UNSUPPORTED;
    if (network !== PAYMENT_NETWORK) return UNSUPPORTED;
    if (typeof asset !== 'string' || asset.toLowerCase() !== PAYMENT_ASSET.toLowerCase()) return UNSUPPORTED;
    if (typeof payTo !== 'string' || !ADDRESS.test(payTo)) return UNSUPPORTED;
    if (typeof amount !== 'string' || !AMOUNT.test(amount)) return AMOUNT_INVALID;
    const units = Number(amount);
    if (!Number.isSafeInteger(units) || units < 1 || units > MAX_PAYMENT_UNITS) return AMOUNT_INVALID;
    return { ok: true, value: { scheme: 'exact', network: PAYMENT_NETWORK, asset, amount: units, payTo } };
  } catch {
    return UNSUPPORTED;
  }
}
