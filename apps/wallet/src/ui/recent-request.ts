import { formatUsdc } from '@trick-or-trust/seal';

/** The shop and the amount of a payment request, read from its challenge purpose. */
export interface RequestSummary {
  /** USDC with up to 6 decimals and no trailing zeros, for example "0.03". */
  readonly amount: string;
  /** The shop's host with its port if any, for example "library.pablodrum.xyz". */
  readonly shop: string;
}

const PURPOSE_PREFIX = 'ttt-pay/';

/**
 * Reads the shop (`s=`) and the amount (`a=`, USDC base units) from a payment request's purpose, such as
 * `ttt-pay/2 s=https://library.pablodrum.xyz p=0x... a=30000 ...`. Other fields are ignored.
 * Returns undefined when the purpose is not a payment purpose or either field is missing or invalid.
 * The caller then shows no detail, never the raw purpose text.
 */
export function summarizeRequest(purpose: string): RequestSummary | undefined {
  if (!purpose.startsWith(PURPOSE_PREFIX)) return undefined;
  const fields = new Map<string, string>();
  for (const part of purpose.split(' ').slice(1)) {
    const eq = part.indexOf('=');
    if (eq > 0) fields.set(part.slice(0, eq), part.slice(eq + 1));
  }
  const origin = fields.get('s');
  const units = fields.get('a');
  if (origin === undefined || units === undefined || !/^\d+$/.test(units)) return undefined;
  const value = Number(units);
  if (!Number.isSafeInteger(value)) return undefined;
  const amount = formatUsdc(value);
  if (amount === '') return undefined;
  let shop: string;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    shop = url.host;
  } catch {
    return undefined;
  }
  if (shop === '') return undefined;
  return { amount, shop };
}
