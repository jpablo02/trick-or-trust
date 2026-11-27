import { canonicalOrigin } from '@trick-or-trust/seal';
import {
  ALLOWED_ASSET,
  ALLOWED_NETWORK,
  ALLOWED_SCHEME,
  DEFAULT_DATA_DIR,
  DEFAULT_FACILITATOR_URL,
  DEFAULT_LOG_SIZE,
  DEFAULT_NONCE_SECONDS,
  DEFAULT_PORT,
  MAX_LOG_SIZE,
  MAX_NONCE_SECONDS,
  MAX_ORIGIN_LENGTH,
  MIN_LOG_SIZE,
  MIN_NONCE_SECONDS,
} from './constants.js';

export interface Config {
  /** Canonical origin of the Library: the audience of every challenge. */
  readonly origin: string;
  readonly port: number;
  /** Public receiving address. The Library holds no private key. */
  readonly payTo: string;
  readonly facilitatorUrl: string;
  /** did:jwk of the Registry that issues person credentials. */
  readonly registryDid: string;
  /** Full list URL (`.../v1/revocations`). A base URL in the environment is resolved to it. */
  readonly revocationsUrl: string;
  readonly dataDir: string;
  readonly nonceSeconds: number;
  readonly logSize: number;
  readonly network: typeof ALLOWED_NETWORK;
  readonly asset: typeof ALLOWED_ASSET;
  readonly scheme: typeof ALLOWED_SCHEME;
}

/** Names the offending variable only; never contains a value. */
export type ConfigError = { readonly variable: string };

export type ConfigResult<T = Config> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ConfigError };

type Env = Readonly<Record<string, string | undefined>>;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const DID_JWK = /^did:jwk:[A-Za-z0-9_-]{1,2048}$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

const bad = (variable: string): ConfigResult => ({ ok: false, error: { variable } });

/** Unset means the default. Anything else must be a decimal integer in [min, max]. */
function intInRange(raw: string | undefined, fallback: number, min: number, max: number): number | undefined {
  if (raw === undefined) return fallback;
  const t = raw.trim();
  if (!/^[0-9]{1,9}$/.test(t)) return undefined;
  const n = Number(t);
  return n >= min && n <= max ? n : undefined;
}

/** An http(s) URL without user information. `http` only for localhost and 127.0.0.1. */
function secureUrl(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.username !== '' || url.password !== '' || url.hash !== '') return undefined;
  if (url.protocol === 'https:') return url.href;
  if (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)) return url.href;
  return undefined;
}

const REVOCATIONS_PATH = '/v1/revocations';

/**
 * Resolves GATEKEEPER_REVOCATIONS_URL to the full list URL. Accepts the registry base URL or the
 * full `.../v1/revocations` form (trailing slashes tolerated), like `TTT_REVOCATIONS_URL` in the pay tool.
 * Validation is `secureUrl`, so anything it rejects stays rejected (`undefined`).
 */
export function resolveRevocationsUrl(raw: string): string | undefined {
  const safe = secureUrl(raw);
  if (safe === undefined) return undefined;
  const url = new URL(safe);
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname = path.endsWith(REVOCATIONS_PATH) ? path : `${path}${REVOCATIONS_PATH}`;
  return url.href;
}

/** A Canonical_Origin of at most 80 characters, `https` unless the host is localhost or 127.0.0.1. */
function parseOrigin(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const t = raw.trim();
  if (t.length === 0 || t.length > MAX_ORIGIN_LENGTH) return undefined;
  const origin = canonicalOrigin(t);
  if (!origin.ok || origin.value !== t) return undefined;
  const url = new URL(t);
  if (url.protocol === 'https:') return t;
  return LOCAL_HOSTS.has(url.hostname) ? t : undefined;
}

/** Pure: validates the given environment. Reports the first offending variable name, never a value. */
export function loadConfig(env: Env): ConfigResult {
  const origin = parseOrigin(env['GATEKEEPER_PUBLIC_ORIGIN']);
  if (origin === undefined) return bad('GATEKEEPER_PUBLIC_ORIGIN');

  const port = intInRange(env['GATEKEEPER_PORT'], DEFAULT_PORT, 1, 65_535);
  if (port === undefined) return bad('GATEKEEPER_PORT');

  const payTo = env['GATEKEEPER_PAY_TO']?.trim();
  if (payTo === undefined || !ADDRESS.test(payTo)) return bad('GATEKEEPER_PAY_TO');

  const facilitatorRaw = env['GATEKEEPER_FACILITATOR_URL'];
  const facilitatorUrl = secureUrl(facilitatorRaw === undefined ? DEFAULT_FACILITATOR_URL : facilitatorRaw.trim());
  if (facilitatorUrl === undefined) return bad('GATEKEEPER_FACILITATOR_URL');

  const registryDid = env['GATEKEEPER_REGISTRY_DID']?.trim();
  if (registryDid === undefined || !DID_JWK.test(registryDid)) return bad('GATEKEEPER_REGISTRY_DID');

  const revocationsRaw = env['GATEKEEPER_REVOCATIONS_URL']?.trim();
  const revocationsUrl = revocationsRaw === undefined ? undefined : resolveRevocationsUrl(revocationsRaw);
  if (revocationsUrl === undefined) return bad('GATEKEEPER_REVOCATIONS_URL');

  const dataDirRaw = env['GATEKEEPER_DATA_DIR'];
  const dataDir = dataDirRaw === undefined ? DEFAULT_DATA_DIR : dataDirRaw.trim();
  if (dataDir.length === 0 || dataDir.length > 1024 || dataDir.includes('\0')) return bad('GATEKEEPER_DATA_DIR');

  const nonceSeconds = intInRange(
    env['GATEKEEPER_NONCE_SECONDS'],
    DEFAULT_NONCE_SECONDS,
    MIN_NONCE_SECONDS,
    MAX_NONCE_SECONDS,
  );
  if (nonceSeconds === undefined) return bad('GATEKEEPER_NONCE_SECONDS');

  const logSize = intInRange(env['GATEKEEPER_LOG_SIZE'], DEFAULT_LOG_SIZE, MIN_LOG_SIZE, MAX_LOG_SIZE);
  if (logSize === undefined) return bad('GATEKEEPER_LOG_SIZE');

  return {
    ok: true,
    value: {
      origin,
      port,
      payTo,
      facilitatorUrl,
      registryDid,
      revocationsUrl,
      dataDir,
      nonceSeconds,
      logSize,
      network: ALLOWED_NETWORK,
      asset: ALLOWED_ASSET,
      scheme: ALLOWED_SCHEME,
    },
  };
}

/**
 * Fail closed: true only for the Allowed_Network, the Allowed_Asset and the `exact` scheme.
 * Compared exactly (the asset is an address, so no case folding).
 */
export function isAllowedPaymentOption(option: { network: unknown; asset: unknown; scheme: unknown }): boolean {
  return option.network === ALLOWED_NETWORK && option.asset === ALLOWED_ASSET && option.scheme === ALLOWED_SCHEME;
}

/** Throws with the variable name only. For use at start-up. */
export function loadConfigOrThrow(env: Env): Config {
  const result = loadConfig(env);
  if (!result.ok) throw new Error(result.error.variable);
  return result.value;
}
