// Gatekeeper purpose (gatekeeper design, "purpose-v2.ts"): the signed Challenge `purpose` of an Owner
// approval for one purchase outside the mandate limits. Pure and browser-safe.
//
//   ttt-pay/2 s=<origin> p=<payTo> a=<amount> t=<asset> n=<network> r=<reason> k=<nonce>
//
// Single spaces, fixed order, at most 256 characters. No field is ever shortened.
// The ttt-pay/1 grammar lives in the Guard and is not touched.

export const GATEKEEPER_PURPOSE_PREFIX = 'ttt-pay/2';
export const MAX_GATEKEEPER_PURPOSE_LENGTH = 256;
/** With the Allowed_Network, a 22-character nonce and a 10-digit amount, an origin this long always fits. */
export const MAX_GATEKEEPER_ORIGIN_LENGTH = 80;
export const GATEKEEPER_PURPOSE_REASONS = ['over_payment_limit', 'over_daily_limit'] as const;
export type GatekeeperPurposeReason = (typeof GATEKEEPER_PURPOSE_REASONS)[number];

const MAX_AMOUNT = 1_000_000_000;

/** The facts a Gatekeeper purpose carries. `amount` is in base units. */
export interface GatekeeperPurpose {
  /** Canonical origin of the shop (WHATWG `URL.origin` of an http or https URL). */
  readonly origin: string;
  /** `0x` plus 40 hex digits. */
  readonly payTo: string;
  /** Integer `1..1000000000`. */
  readonly amount: number;
  /** `0x` plus 40 hex digits. Any asset parses, so the Wallet can show it and refuse approval. */
  readonly asset: string;
  /** `eip155:<digits>`. Any chain parses, so the Wallet can show it and refuse approval. */
  readonly network: string;
  readonly reason: GatekeeperPurposeReason;
  /** The Library nonce: 22 base64url characters. */
  readonly nonce: string;
}

export type GatekeeperPurposeResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: 'purpose_too_long' | 'invalid_field' };

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const AMOUNT = /^[1-9][0-9]{0,9}$/;
const NETWORK = /^eip155:(?:0|[1-9][0-9]{0,31})$/;
const NONCE = /^[A-Za-z0-9_-]{22}$/;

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
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 && v <= MAX_AMOUNT;
const isNetwork = (v: unknown): v is string => typeof v === 'string' && NETWORK.test(v);
const isNonce = (v: unknown): v is string => typeof v === 'string' && NONCE.test(v);
const isReason = (v: unknown): v is GatekeeperPurposeReason =>
  typeof v === 'string' && (GATEKEEPER_PURPOSE_REASONS as readonly string[]).includes(v);

/**
 * Builds the purpose from the facts alone. Fails with `purpose_too_long` instead of shortening
 * anything, and with `invalid_field` for a malformed fact. Never throws.
 */
export function buildGatekeeperPurpose(facts: GatekeeperPurpose): GatekeeperPurposeResult {
  try {
    const { origin, payTo, amount, asset, network, reason, nonce } = facts;
    if (typeof origin !== 'string' || !isCanonicalOrigin(origin)) return { ok: false, error: 'invalid_field' };
    if (!isAddress(payTo) || !isAmount(amount) || !isAddress(asset) || !isNetwork(network)) {
      return { ok: false, error: 'invalid_field' };
    }
    if (!isReason(reason) || !isNonce(nonce)) return { ok: false, error: 'invalid_field' };
    const text = `${GATEKEEPER_PURPOSE_PREFIX} s=${origin} p=${payTo} a=${amount} t=${asset} n=${network} r=${reason} k=${nonce}`;
    if (text.length > MAX_GATEKEEPER_PURPOSE_LENGTH) return { ok: false, error: 'purpose_too_long' };
    return { ok: true, value: text };
  } catch {
    return { ok: false, error: 'invalid_field' };
  }
}

const KEYS = ['s', 'p', 'a', 't', 'n', 'r', 'k'] as const;

/** Total and strict: any deviation from the grammar returns `undefined`. Never throws. */
export function parseGatekeeperPurpose(text: unknown): GatekeeperPurpose | undefined {
  try {
    if (typeof text !== 'string' || text.length > MAX_GATEKEEPER_PURPOSE_LENGTH) return undefined;
    const parts = text.split(' ');
    if (parts.length !== KEYS.length + 1 || parts[0] !== GATEKEEPER_PURPOSE_PREFIX) return undefined;
    const values: string[] = [];
    for (let i = 0; i < KEYS.length; i += 1) {
      const part = parts[i + 1] as string;
      const head = `${KEYS[i] as string}=`;
      if (!part.startsWith(head)) return undefined;
      values.push(part.slice(head.length));
    }
    const [origin, payTo, amountText, asset, network, reason, nonce] = values as [
      string, string, string, string, string, string, string,
    ];
    if (!isCanonicalOrigin(origin)) return undefined;
    if (!isAddress(payTo) || !isAddress(asset) || !isNetwork(network) || !isReason(reason) || !isNonce(nonce)) {
      return undefined;
    }
    if (!AMOUNT.test(amountText)) return undefined;
    const amount = Number(amountText);
    if (!isAmount(amount)) return undefined;
    return { origin, payTo, amount, asset, network, reason, nonce };
  } catch {
    return undefined;
  }
}
