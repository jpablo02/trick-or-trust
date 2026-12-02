import { didToJwk } from '@trick-or-trust/seal';
import type { Did } from '@trick-or-trust/seal';
import { BASE_SEPOLIA_EXPLORER_ORIGIN } from './hosts.js';

export interface WalletConfig {
  registryOrigin: string;
  registryDid: Did;
  /** Origins from VITE_DEMO_HOSTS: the Relay of this deployment. Built in, so allowed from the first run. Optional for callers that build a config by hand. */
  demoHosts?: readonly string[];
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

  return { ok: true, value: { registryOrigin, registryDid: did as Did, demoHosts: parseDemoHosts(env['VITE_DEMO_HOSTS'], registryOrigin) } };
}

/**
 * The origins built into this deployment: the Registry, the demo hosts and the explorer that serves the pocket.
 * Always allowed from the first run.
 */
export function builtInHosts(config: WalletConfig): string[] {
  return [...new Set([config.registryOrigin, ...(config.demoHosts ?? []), BASE_SEPOLIA_EXPLORER_ORIGIN])];
}

/**
 * Built-in hosts for a config that may be invalid. The explorer stays built in, because the pocket does not
 * depend on the Registry.
 */
export function builtInHostsFor(result: ConfigResult): string[] {
  return result.ok ? builtInHosts(result.value) : [BASE_SEPOLIA_EXPLORER_ORIGIN];
}

/** Comma-separated VITE_DEMO_HOSTS. An entry that is not an allowed origin is skipped; the build already rejects it. */
function parseDemoHosts(raw: unknown, registryOrigin: string): string[] {
  if (typeof raw !== 'string') return [];
  const origins = raw
    .split(',')
    .map((entry) => parseOrigin(entry.trim()))
    .filter((origin): origin is string => origin !== undefined && origin !== registryOrigin);
  return [...new Set(origins)];
}
