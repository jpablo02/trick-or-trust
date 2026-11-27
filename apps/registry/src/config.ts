import { jwkToDid } from '@trick-or-trust/seal';
import type { Did, PrivateJwk, PublicJwk } from '@trick-or-trust/seal';
import { DEFAULT_MAX_ENTRIES, DEFAULT_MAX_NONCES, DEFAULT_NONCE_RATE_LIMIT } from './constants.js';

export interface Config {
  registryKey: PrivateJwk;
  registryDid: Did;
  registryPublicJwk: PublicJwk;
  githubClientId: string;
  githubClientSecret: string;
  /** Public base URL without a trailing slash. */
  baseUrl: string;
  port: number;
  /** True when baseUrl starts with https://. */
  secureCookies: boolean;
  nonceRateLimit: number;
  nonceMaxEntries: number;
  storeMaxEntries: number;
  /** Exact origins (scheme, host, port) allowed for CORS on the Wallet-facing routes. Empty means no CORS headers. */
  allowedOrigins: readonly string[];
  /** Directory of the revocation store (`REGISTRY_DATA_DIR`). Absent when unset or blank: the revocation routes answer 503. */
  dataDir?: string;
}

/** Names the offending variable only; never contains a value. */
export type ConfigError = { variable: string };

export type ConfigResult = { ok: true; value: Config } | { ok: false; error: ConfigError };

const DEFAULT_PORT = 3000;

const bad = (variable: string): ConfigResult => ({ ok: false, error: { variable } });

function required(env: Record<string, string | undefined>, name: string): string | undefined {
  const v = env[name];
  return v === undefined || v.trim() === '' ? undefined : v;
}

function positiveInt(raw: string | undefined, fallback: number): number | undefined {
  if (raw === undefined) return fallback;
  const t = raw.trim();
  if (!/^[0-9]+$/.test(t)) return undefined;
  const n = Number(t);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/** Comma-separated exact origins. Unset or blank means an empty list. Returns undefined when any entry is invalid. */
function parseOrigins(raw: string | undefined): readonly string[] | undefined {
  if (raw === undefined || raw.trim() === '') return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const entry = part.trim();
    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      return undefined;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    if (url.username !== '' || url.password !== '') return undefined;
    if (url.origin !== entry) return undefined;
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

export function loadConfig(env: Record<string, string | undefined>): ConfigResult {
  const rawKey = required(env, 'REGISTRY_KEY');
  if (rawKey === undefined) return bad('REGISTRY_KEY');
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawKey);
  } catch {
    return bad('REGISTRY_KEY');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return bad('REGISTRY_KEY');
  const key = parsed as Record<string, unknown>;
  if (typeof key['d'] !== 'string' || key['d'] === '') return bad('REGISTRY_KEY');
  const { d: _d, ...rest } = key;
  const publicPart = { kty: rest['kty'], crv: rest['crv'], x: rest['x'], y: rest['y'] };
  const did = jwkToDid(publicPart);
  if (!did.ok) return bad('REGISTRY_KEY');

  const githubClientId = required(env, 'GITHUB_CLIENT_ID');
  if (githubClientId === undefined) return bad('GITHUB_CLIENT_ID');
  const githubClientSecret = required(env, 'GITHUB_CLIENT_SECRET');
  if (githubClientSecret === undefined) return bad('GITHUB_CLIENT_SECRET');
  const rawBase = required(env, 'PUBLIC_BASE_URL');
  if (rawBase === undefined) return bad('PUBLIC_BASE_URL');
  const baseUrl = rawBase.trim().replace(/\/+$/, '');
  if (baseUrl === '') return bad('PUBLIC_BASE_URL');

  const port = positiveInt(env['PORT'], DEFAULT_PORT);
  if (port === undefined) return bad('PORT');
  const nonceRateLimit = positiveInt(env['NONCE_RATE_LIMIT'], DEFAULT_NONCE_RATE_LIMIT);
  if (nonceRateLimit === undefined) return bad('NONCE_RATE_LIMIT');
  const nonceMaxEntries = positiveInt(env['NONCE_MAX_ENTRIES'], DEFAULT_MAX_NONCES);
  if (nonceMaxEntries === undefined) return bad('NONCE_MAX_ENTRIES');
  const storeMaxEntries = positiveInt(env['STORE_MAX_ENTRIES'], DEFAULT_MAX_ENTRIES);
  if (storeMaxEntries === undefined) return bad('STORE_MAX_ENTRIES');

  const allowedOrigins = parseOrigins(env['REGISTRY_ALLOWED_ORIGINS']);
  if (allowedOrigins === undefined) return bad('REGISTRY_ALLOWED_ORIGINS');

  // Unset or blank means "no persistence"; the value is used as given (trimmed).
  const dataDir = required(env, 'REGISTRY_DATA_DIR')?.trim();

  return {
    ok: true,
    value: {
      registryKey: parsed as PrivateJwk,
      registryDid: did.value,
      registryPublicJwk: publicPart as PublicJwk,
      githubClientId,
      githubClientSecret,
      baseUrl,
      port,
      secureCookies: baseUrl.startsWith('https://'),
      nonceRateLimit,
      nonceMaxEntries,
      storeMaxEntries,
      allowedOrigins,
      ...(dataDir === undefined ? {} : { dataDir }),
    },
  };
}
