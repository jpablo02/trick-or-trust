import {
  DEFAULT_MAX_CHALLENGES,
  DEFAULT_MAX_POLLS,
  DEFAULT_PORT,
  DEFAULT_RATE_LIMIT_PER_MINUTE,
  MAX_MAX_CHALLENGES,
  MAX_MAX_POLLS,
  MAX_RATE_LIMIT_PER_MINUTE,
} from './constants.js';

export interface Config {
  readonly port: number;
  /** Exact origins (scheme, host, port) allowed for CORS. Empty means no CORS headers. */
  readonly allowedOrigins: readonly string[];
  readonly rateLimitPerMinute: number;
  readonly maxChallenges: number;
  readonly maxPolls: number;
}

/** Names the offending variable only; never contains a value. */
export type ConfigError = { readonly variable: string };

export type ConfigResult<T = Config> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ConfigError };

type Env = Readonly<Record<string, string | undefined>>;

/** Unset means the default. Anything else must be a decimal integer in [min, max]. */
function intInRange(raw: string | undefined, fallback: number, min: number, max: number): number | undefined {
  if (raw === undefined) return fallback;
  const t = raw.trim();
  if (!/^[0-9]{1,9}$/.test(t)) return undefined;
  const n = Number(t);
  return n >= min && n <= max ? n : undefined;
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

const bad = (variable: string): ConfigResult => ({ ok: false, error: { variable } });

/** Pure: validates the given environment. Reports the first offending variable name, never a value. */
export function loadConfig(env: Env): ConfigResult {
  const port = intInRange(env['PORT'], DEFAULT_PORT, 1, 65_535);
  if (port === undefined) return bad('PORT');
  const allowedOrigins = parseOrigins(env['RELAY_ALLOWED_ORIGINS']);
  if (allowedOrigins === undefined) return bad('RELAY_ALLOWED_ORIGINS');
  const rateLimitPerMinute = intInRange(
    env['RELAY_RATE_LIMIT_PER_MINUTE'],
    DEFAULT_RATE_LIMIT_PER_MINUTE,
    1,
    MAX_RATE_LIMIT_PER_MINUTE,
  );
  if (rateLimitPerMinute === undefined) return bad('RELAY_RATE_LIMIT_PER_MINUTE');
  const maxChallenges = intInRange(env['RELAY_MAX_CHALLENGES'], DEFAULT_MAX_CHALLENGES, 1, MAX_MAX_CHALLENGES);
  if (maxChallenges === undefined) return bad('RELAY_MAX_CHALLENGES');
  const maxPolls = intInRange(env['RELAY_MAX_POLLS'], DEFAULT_MAX_POLLS, 1, MAX_MAX_POLLS);
  if (maxPolls === undefined) return bad('RELAY_MAX_POLLS');
  return { ok: true, value: { port, allowedOrigins, rateLimitPerMinute, maxChallenges, maxPolls } };
}
