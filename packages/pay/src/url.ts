// URL validation of the pay tool (Requirements 7.2, 7.3). Pure and total: no request is made before it passes.
import { canonicalOrigin } from '@trick-or-trust/seal';

export const MAX_URL_LENGTH = 2048;

export interface ValidUrl {
  /** The URL to request: normalized by the WHATWG parser, without a fragment. */
  readonly url: string;
  /** Counterparty_Key: the canonical origin (scheme, host, port) of the URL. */
  readonly origin: string;
}

export type UrlResult = { readonly ok: true; readonly value: ValidUrl } | { readonly ok: false; readonly code: 'url_invalid' };

const INVALID: UrlResult = { ok: false, code: 'url_invalid' };
// Spaces, C0 and C1 controls: the URL parser would strip or encode some of them silently.
const FORBIDDEN_CHARACTER = /[\u0000-\u0020\u007f-\u009f]/;

/**
 * Accepts `https`, or `http` only when the host is `localhost` or `127.0.0.1`. Refuses user information,
 * any other scheme, control characters and anything longer than 2048 characters. Never throws.
 */
export function validatePayUrl(input: unknown): UrlResult {
  try {
    if (typeof input !== 'string' || input.length === 0 || input.length > MAX_URL_LENGTH) return INVALID;
    if (FORBIDDEN_CHARACTER.test(input)) return INVALID;
    const parsed = new URL(input);
    const loopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (parsed.protocol === 'http:' ? !loopback : parsed.protocol !== 'https:') return INVALID;
    if (parsed.username !== '' || parsed.password !== '') return INVALID;
    // The Seal's canonicalOrigin also rejects `https://@host` and other user-information spellings.
    const origin = canonicalOrigin(input);
    if (!origin.ok || origin.value !== parsed.origin) return INVALID;
    parsed.hash = '';
    if (parsed.href.length > MAX_URL_LENGTH) return INVALID;
    return { ok: true, value: { url: parsed.href, origin: origin.value } };
  } catch {
    return INVALID;
  }
}
