/**
 * Pure format validators for every setting the Doctor reads.
 * None of them echoes its input.
 */

const TELEGRAM_TOKEN = /^\d{8,10}:[A-Za-z0-9_-]{35}$/;
const TELEGRAM_CHAT_ID = /^-?\d{1,20}$/;
const GITHUB_CLIENT_ID = /^(?:Iv1\.[0-9a-f]{16}|[A-Za-z0-9]{20})$/;
const GITHUB_CLIENT_SECRET = /^[0-9a-f]{40}$/;
// 43 base64url characters that decode to exactly 32 bytes (the last char's low 2 bits are zero padding).
const B64URL_32 = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

export function isTelegramToken(v: string): boolean {
  return TELEGRAM_TOKEN.test(v);
}

export function isTelegramChatId(v: string): boolean {
  return TELEGRAM_CHAT_ID.test(v);
}

export function isGithubClientId(v: string): boolean {
  return GITHUB_CLIENT_ID.test(v);
}

export function isGithubClientSecret(v: string): boolean {
  return GITHUB_CLIENT_SECRET.test(v);
}

export interface P256PublicPart {
  readonly kty: 'EC';
  readonly crv: 'P-256';
  readonly x: string;
  readonly y: string;
}

export type P256PrivateJwkResult =
  | { readonly ok: true; readonly publicPart: P256PublicPart; readonly secrets: readonly string[] }
  | { readonly ok: false };

/** Validates a P-256 private JWK. `secrets` holds the `d` member and the raw text. */
export function parseP256PrivateJwk(text: string): P256PrivateJwkResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { ok: false };
  const o = parsed as Record<string, unknown>;
  if (o.kty !== 'EC' || o.crv !== 'P-256') return { ok: false };
  const { x, y, d } = o;
  if (typeof x !== 'string' || typeof y !== 'string' || typeof d !== 'string') return { ok: false };
  if (!B64URL_32.test(x) || !B64URL_32.test(y) || !B64URL_32.test(d)) return { ok: false };
  return { ok: true, publicPart: { kty: 'EC', crv: 'P-256', x, y }, secrets: [d, text] };
}

/** Accepts only a bare http(s) origin: no path, no trailing slash, no credentials. */
export function parseOrigin(v: string): boolean {
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username !== '' || url.password !== '') return false;
  return url.origin === v;
}

/** Comma-separated list of origins; every entry must pass `parseOrigin`. */
export function parseOriginList(v: string): boolean {
  const entries = v.split(',').map((e) => e.trim());
  if (entries.length === 0) return false;
  return entries.every((e) => parseOrigin(e));
}

export function isHttpUrl(v: string): boolean {
  try {
    const url = new URL(v);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isLocalHttpOrigin(v: string): boolean {
  return v.startsWith('http://localhost') || v.startsWith('http://127.0.0.1');
}
