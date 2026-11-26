/** Spending cap check: a mandate in miniature. Pure and deterministic, no I/O. */

export const ALLOWED_NETWORK = "eip155:84532"; // Base Sepolia
export const ALLOWED_ASSET = "0x036CbD53842c5426634e7929541eC2318f3dCF7e"; // test USDC

export interface AskedPayment {
  network: string;
  asset: string;
  /** Amount in asset base units (USDC has 6 decimals). */
  amount: string;
}

export type CapDecision = { ok: true } | { ok: false; reason: string };

/** Fails closed: anything unexpected or malformed is a refusal. */
export function checkPaymentCap(asked: AskedPayment, maxAmount: bigint): CapDecision {
  if (asked.network !== ALLOWED_NETWORK) {
    return { ok: false, reason: `network ${asked.network} is not ${ALLOWED_NETWORK}` };
  }
  if (typeof asked.asset !== "string" || asked.asset.toLowerCase() !== ALLOWED_ASSET.toLowerCase()) {
    return { ok: false, reason: `asset ${asked.asset} is not ${ALLOWED_ASSET}` };
  }
  if (typeof asked.amount !== "string" || !/^\d+$/.test(asked.amount)) {
    return { ok: false, reason: `amount ${JSON.stringify(asked.amount)} is not a base-unit integer` };
  }
  if (BigInt(asked.amount) > maxAmount) {
    return { ok: false, reason: `amount ${asked.amount} exceeds MAX_AMOUNT ${maxAmount}` };
  }
  return { ok: true };
}
