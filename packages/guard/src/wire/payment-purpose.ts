// Payment purpose (agent-payments design, "2. Guard changes"): the signed Challenge `purpose` of a
// payment approval. Built by the pay tool from the seller's requirement and origin only, parsed by the
// Wallet to show the payment screen. Browser-safe and pure.
//
//   ttt-pay/1 s=<origin> p=<payTo> a=<amount> t=<asset> n=<network> r=<reason>
//
// Single spaces, fixed order, at most 256 characters. No field is ever shortened.

export const PAYMENT_PURPOSE_PREFIX = 'ttt-pay/1';
export const MAX_PAYMENT_PURPOSE_LENGTH = 256;
export const MAX_PURPOSE_ORIGIN_LENGTH = 105;
export const MAX_PURPOSE_AMOUNT = 1_000_000_000;
export const PAYMENT_PURPOSE_REASONS = ['no_mandate', 'over_payment_limit', 'over_daily_limit'] as const;
export type PaymentPurposeReason = (typeof PAYMENT_PURPOSE_REASONS)[number];

/** The facts a payment purpose carries. `amount` is in base units. */
export interface PaymentPurpose {
  /** Canonical origin of the seller (WHATWG `URL.origin` of an http or https URL). */
  readonly origin: string;
  /** `0x` plus 40 hex digits. */
  readonly payTo: string;
  /** Integer `1..1000000000`. */
  readonly amount: number;
  /** `0x` plus 40 hex digits. Any asset parses, so the Wallet can show it and refuse approval. */
  readonly asset: string;
  /** `eip155:<digits>`. Any chain parses, so the Wallet can show it and refuse approval. */
  readonly network: string;
  readonly reason: PaymentPurposeReason;
}
export type ParsedPurpose = PaymentPurpose;

/** `purpose_too_long`: the text would exceed 256 characters (or the origin 105). `invalid_field`: a fact is malformed. */
export type PaymentPurposeError = 'purpose_too_long' | 'invalid_field';
export type PaymentPurposeResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: PaymentPurposeError };

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const AMOUNT = /^[1-9][0-9]{0,9}$/;
const NETWORK = /^eip155:(?:0|[1-9][0-9]{0,31})$/;

function isCanonicalOrigin(value: string): boolean {
  if (value.length === 0 || value.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value;
}
const isAddress = (v: unknown): v is string => typeof v === 'string' && ADDRESS.test(v);
const isAmount = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 && v <= MAX_PURPOSE_AMOUNT;
const isNetwork = (v: unknown): v is string => typeof v === 'string' && NETWORK.test(v);
const isReason = (v: unknown): v is PaymentPurposeReason =>
  typeof v === 'string' && (PAYMENT_PURPOSE_REASONS as readonly string[]).includes(v);

/**
 * Builds the purpose from the facts alone (no other property of `facts` is read). Fails with
 * `purpose_too_long` instead of shortening anything. Never throws.
 */
export function buildPaymentPurpose(facts: PaymentPurpose): PaymentPurposeResult {
  try {
    const { origin, payTo, amount, asset, network, reason } = facts;
    if (typeof origin !== 'string' || !isCanonicalOrigin(origin)) return { ok: false, error: 'invalid_field' };
    if (!isAddress(payTo) || !isAmount(amount) || !isAddress(asset) || !isNetwork(network) || !isReason(reason)) {
      return { ok: false, error: 'invalid_field' };
    }
    if (origin.length > MAX_PURPOSE_ORIGIN_LENGTH) return { ok: false, error: 'purpose_too_long' };
    const text = `${PAYMENT_PURPOSE_PREFIX} s=${origin} p=${payTo} a=${amount} t=${asset} n=${network} r=${reason}`;
    if (text.length > MAX_PAYMENT_PURPOSE_LENGTH) return { ok: false, error: 'purpose_too_long' };
    return { ok: true, value: text };
  } catch {
    return { ok: false, error: 'invalid_field' };
  }
}

const KEYS = ['s', 'p', 'a', 't', 'n', 'r'] as const;

/** Total and strict: any deviation from the grammar returns `undefined`. Never throws. */
export function parsePaymentPurpose(text: unknown): ParsedPurpose | undefined {
  try {
    if (typeof text !== 'string' || text.length > MAX_PAYMENT_PURPOSE_LENGTH) return undefined;
    const parts = text.split(' ');
    if (parts.length !== KEYS.length + 1 || parts[0] !== PAYMENT_PURPOSE_PREFIX) return undefined;
    const values: string[] = [];
    for (let i = 0; i < KEYS.length; i += 1) {
      const part = parts[i + 1] as string;
      const head = `${KEYS[i] as string}=`;
      if (!part.startsWith(head)) return undefined;
      values.push(part.slice(head.length));
    }
    const [origin, payTo, amountText, asset, network, reason] = values as [string, string, string, string, string, string];
    if (origin.length > MAX_PURPOSE_ORIGIN_LENGTH || !isCanonicalOrigin(origin)) return undefined;
    if (!isAddress(payTo) || !isAddress(asset) || !isNetwork(network) || !isReason(reason)) return undefined;
    if (!AMOUNT.test(amountText)) return undefined;
    const amount = Number(amountText);
    if (!isAmount(amount)) return undefined;
    return { origin, payTo, amount, asset, network, reason };
  } catch {
    return undefined;
  }
}
