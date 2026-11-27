// Decision log (Requirements 13.5, 13.6, 13.7). One JSON line per sensitive decision.
// No tool_input and no secrets: the tool name goes through `redact` and is cut to 256 characters.
import { redact } from './core/deny.js';
import type { DenyCode } from './core/deny.js';
import type { Fs } from './deps.js';

export const LOG_FILE_MODE = 0o600;
export const LOG_DIR_MODE = 0o700;
export const MAX_LOG_TOOL_LENGTH = 256;
export const DEFAULT_STORE_DIR = '.trick-or-trust/agent';

export interface DecisionLogEntry {
  readonly at: number;
  readonly decision: 'allow' | 'deny';
  readonly tool: string;
  /** Empty when no Challenge was created. */
  readonly challengeId: string;
  /** Empty on allow. */
  readonly reason: string;
  /** Names of the tool_input fields, never values. Written sorted and deduplicated. */
  readonly fields?: readonly string[];
  /**
   * Optional flat record of short strings and numbers (used by the pay tool: origin, payTo, amount, network,
   * reason, mandate id). Written only when present. Values are redacted and cut; see `formatDetail`.
   */
  readonly detail?: Readonly<Record<string, string | number>>;
}

export const MAX_LOG_FIELD_LENGTH = 64;
export const MAX_LOG_FIELDS = 32;
/** Bounds of `detail`: key shape, number of keys and length of a string value. */
export const LOG_DETAIL_KEY = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
export const MAX_LOG_DETAIL_KEYS = 16;
export const MAX_LOG_DETAIL_VALUE_LENGTH = 256;

export type LogResult = { readonly ok: true } | { readonly ok: false; readonly code: Extract<DenyCode, 'log_unavailable'> };

export interface LogLocation {
  /** `TTT_GUARD_LOG`. Wins when set and not empty. */
  readonly logPath?: string | undefined;
  /** `TTT_AGENT_STORE`. Default `~/.trick-or-trust/agent`. */
  readonly agentStore?: string | undefined;
}

/** `TTT_GUARD_LOG`, else `<store>/guard.log`. Pure apart from the Fs reads of platform and homedir. */
export function resolveLogPath(location: LogLocation, fs: Pick<Fs, 'homedir' | 'platform'>): string {
  if (location.logPath !== undefined && location.logPath !== '') return location.logPath;
  const sep = fs.platform() === 'win32' ? '\\' : '/';
  const store =
    location.agentStore !== undefined && location.agentStore !== ''
      ? location.agentStore
      : `${fs.homedir()}${sep}${DEFAULT_STORE_DIR.replaceAll('/', sep)}`;
  return store.endsWith('/') || store.endsWith('\\') ? `${store}guard.log` : `${store}${sep}guard.log`;
}

/**
 * The `detail` object as written: keys matching `LOG_DETAIL_KEY`, sorted, at most `MAX_LOG_DETAIL_KEYS`;
 * string values redacted and cut to `MAX_LOG_DETAIL_VALUE_LENGTH`; finite numbers as they are. Anything else is dropped.
 */
export function formatDetail(
  detail: Readonly<Record<string, unknown>>,
  secrets: readonly string[],
): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  const keys = Object.keys(detail).filter((k) => LOG_DETAIL_KEY.test(k)).sort();
  for (const key of keys) {
    if (Object.keys(out).length >= MAX_LOG_DETAIL_KEYS) break;
    const value = detail[key];
    if (typeof value === 'string') out[key] = redact(value, secrets).slice(0, MAX_LOG_DETAIL_VALUE_LENGTH);
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
  }
  return out;
}
/**
 * Builds the single JSON line (with trailing newline): the five named fields plus the sorted tool_input field names,
 * then `detail` only when the entry has one. An entry without `detail` gives the same bytes as before it existed.
 */
export function formatLogLine(entry: DecisionLogEntry, secrets: readonly string[]): string {
  const tool = redact(entry.tool, secrets).slice(0, MAX_LOG_TOOL_LENGTH);
  const fields = [...new Set((entry.fields ?? []).map((n) => redact(n, secrets).slice(0, MAX_LOG_FIELD_LENGTH)))]
    .sort()
    .slice(0, MAX_LOG_FIELDS);
  const line: Record<string, unknown> = {
    at: entry.at,
    decision: entry.decision,
    tool,
    challengeId: entry.challengeId,
    reason: entry.reason,
    fields,
  };
  if (entry.detail !== undefined) line['detail'] = formatDetail(entry.detail, secrets);
  return `${JSON.stringify(line)}\n`;
}

function parentDir(path: string): string | undefined {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return i > 0 ? path.slice(0, i) : undefined;
}

/** Appends one entry. Any failure returns `log_unavailable` (the caller denies). Never throws. */
export async function appendDecisionLog(
  fs: Fs,
  path: string,
  entry: DecisionLogEntry,
  secrets: readonly string[],
): Promise<LogResult> {
  try {
    const dir = parentDir(path);
    if (dir !== undefined) await fs.mkdirp(dir, LOG_DIR_MODE);
    await fs.appendFile(path, formatLogLine(entry, secrets), LOG_FILE_MODE);
    return { ok: true };
  } catch {
    return { ok: false, code: 'log_unavailable' };
  }
}
