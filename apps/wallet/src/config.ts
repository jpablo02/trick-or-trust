import { didToJwk } from '@trick-or-trust/seal';
import type { Did } from '@trick-or-trust/seal';

export interface WalletConfig {
  registryOrigin: string;
  registryDid: Did;
}

export type ConfigError =
  | 'registry_origin_missing'
  | 'registry_origin_invalid'
  | 'registry_did_missing'
  | 'registry_did_invalid';

export type ConfigResult =
  | { readonly ok: true; readonly value: WalletConfig }
  | { readonly ok: false; readonly error: ConfigError };

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Returns the normalized origin, or undefined when it is not an allowed absolute origin. */
function parseOrigin(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.username !== '' || url.password !== '') return undefined;
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return undefined;
  if (url.protocol === 'https:') return url.origin;
  if (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)) return url.origin;
  return undefined;
}

/**
 * Reads VITE_REGISTRY_ORIGIN and VITE_REGISTRY_DID and validates them.
 * The origin is an absolute https origin, or http on localhost for development.
 * The DID must decode with the Seal `didToJwk`.
 */
export function loadWalletConfig(env: Record<string, unknown>): ConfigResult {
  const rawOrigin = env['VITE_REGISTRY_ORIGIN'];
  if (rawOrigin === undefined || rawOrigin === null || (typeof rawOrigin === 'string' && rawOrigin.trim() === '')) {
    return { ok: false, error: 'registry_origin_missing' };
  }
  const registryOrigin = typeof rawOrigin === 'string' ? parseOrigin(rawOrigin.trim()) : undefined;
  if (registryOrigin === undefined) return { ok: false, error: 'registry_origin_invalid' };

  const rawDid = env['VITE_REGISTRY_DID'];
  if (rawDid === undefined || rawDid === null || (typeof rawDid === 'string' && rawDid.trim() === '')) {
    return { ok: false, error: 'registry_did_missing' };
  }
  const did = typeof rawDid === 'string' ? rawDid.trim() : undefined;
  if (did === undefined || !didToJwk(did).ok) return { ok: false, error: 'registry_did_invalid' };

  return { ok: true, value: { registryOrigin, registryDid: did as Did } };
}
