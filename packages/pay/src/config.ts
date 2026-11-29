// Pay configuration (agent-payments design, "Configuration"). Same sources as the Guard (process
// environment and the Guard_Env_File), two tiers:
//   base  = store, revocation file, log and cooldown settings. Required for every payment.
//   owner = Relay origin, Wallet URL, Telegram token and chat id. Required only for the `ask` path.
// The pay variables are `TTT_PAY_TOOL_TIMEOUT_SECONDS` (default 305), `TTT_PAY_APPROVAL_SECONDS` (optional)
// and `TTT_SHOP_ORIGIN` (optional, used by `ttt-pay connect`).
import {
  loadEnvSources,
  loadGuardConfig,
  mergeConfigSources,
  VAR_BOT_TOKEN,
  VAR_CHAT_ID,
  VAR_PAY_APPROVAL_SECONDS,
  VAR_PAY_TOOL_TIMEOUT_SECONDS,
  VAR_RELAY_ORIGIN,
  VAR_WALLET_URL,
  type ConfigError,
  type ConfigResult,
  type Fs,
  type GuardConfig,
  type Process,
} from '@trick-or-trust/guard';
import { canonicalOrigin } from '@trick-or-trust/seal';

/** Default MCP tool timeout: the lower bound measured by the live probe of 2026-11-26 (Crew and IDE). */
export const DEFAULT_TOOL_TIMEOUT_SECONDS = 305;
/** The approval deadline never passes this (the Seal and Relay challenge limit is 300 s; this leaves room). */
export const MAX_DEADLINE_SECONDS = 290;
/** Seconds kept between the deadline and the tool timeout. */
export const TOOL_TIMEOUT_MARGIN_SECONDS = 10;
/** Below this many seconds the Owner cannot realistically answer, so the `ask` path is denied. */
export const MIN_ASK_SECONDS = 20;

/** Revocation_Host base URL or full `.../v1/revocations` URL (gatekeeper spec, Requirement 15.1). Read by the pay tool only. */
export const VAR_REVOCATIONS_URL = 'TTT_REVOCATIONS_URL';
/** Registry DID whose key signs person credentials (gatekeeper spec, Requirement 16.6). Read by the pay tool only. */
export const VAR_REGISTRY_DID = 'TTT_REGISTRY_DID';
/** Origin of the demo shop (one-qr-connect, Requirement 2.11). Optional; only `ttt-pay connect` reads it. */
export const VAR_SHOP_ORIGIN = 'TTT_SHOP_ORIGIN';
/** Marks a set TTT_SHOP_ORIGIN that canonicalOrigin rejects. Only `ttt-pay connect` turns it into an error. */
export const SHOP_ORIGIN_INVALID: unique symbol = Symbol('TTT_SHOP_ORIGIN_INVALID');

const MAX_TOOL_TIMEOUT_SECONDS = 86_400;
const MAX_URL_LENGTH = 2048;
const MAX_DID_LENGTH = 2048;
const MAX_APPROVAL_SECONDS = 3_600;

/** Placeholders that let the Guard loader validate the base tier when the owner tier is absent. */
const OWNER_PLACEHOLDERS: Readonly<Record<string, string>> = {
  [VAR_RELAY_ORIGIN]: 'https://owner-settings.invalid',
  [VAR_WALLET_URL]: 'https://owner-settings.invalid',
  [VAR_BOT_TOKEN]: 'placeholder',
  [VAR_CHAT_ID]: '0',
};

export interface PayBaseConfig {
  readonly agentStore?: string;
  readonly revocationsPath?: string;
  readonly logPath?: string;
  readonly dev: boolean;
  readonly retryCooldownSeconds: number;
  readonly denialBurst: number;
}

export interface PayConfig {
  readonly base: PayBaseConfig;
  /** Present only when every owner setting is present and valid. */
  readonly owner: GuardConfig | undefined;
  /** Why `owner` is absent. Variable names only, never values. */
  readonly ownerError: ConfigError | undefined;
  readonly toolTimeoutSeconds: number;
  readonly approvalSeconds: number | undefined;
  /** `approvalDeadlineSeconds(toolTimeoutSeconds, approvalSeconds)`. */
  readonly deadlineSeconds: number;
  /** Revocation_Host base URL (`TTT_REVOCATIONS_URL`), when set. https only, or http on a loopback host. */
  readonly revocationsUrl: string | undefined;
  /** Registry DID (`TTT_REGISTRY_DID`), when set. A `did:jwk:` identifier. */
  readonly registryDid: string | undefined;
  /** Shop origin (`TTT_SHOP_ORIGIN`) in canonical form; undefined when unset or empty; `SHOP_ORIGIN_INVALID` when set but rejected. */
  readonly shopOrigin: string | undefined | typeof SHOP_ORIGIN_INVALID;
  /** Values that must never reach a log or a message. */
  readonly secrets: readonly string[];
}

/** `min(290, toolTimeout - 10, approval)` in whole seconds, never negative. Total for any finite input. */
export function approvalDeadlineSeconds(toolTimeoutSeconds: number, approvalSeconds?: number): number {
  const limits = [MAX_DEADLINE_SECONDS, toolTimeoutSeconds - TOOL_TIMEOUT_MARGIN_SECONDS];
  if (approvalSeconds !== undefined) limits.push(approvalSeconds);
  const smallest = Math.min(...limits);
  return Number.isFinite(smallest) ? Math.max(0, Math.floor(smallest)) : 0;
}

function parseSeconds(raw: string | undefined, max: number, fallback: number | undefined): number | undefined | 'invalid' {
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d{1,6}$/.test(raw)) return 'invalid';
  const n = Number(raw);
  return n >= 1 && n <= max ? n : 'invalid';
}

/** Base URL (or the full `.../v1/revocations` URL) without user information, query or fragment; https, or http on localhost for development. */
function parseBaseUrl(raw: string | undefined): string | undefined | 'invalid' {
  if (raw === undefined || raw === '') return undefined;
  if (raw.length > MAX_URL_LENGTH) return 'invalid';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'invalid';
  }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return 'invalid';
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') return 'invalid';
  return url.origin + (url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, ''));
}

function parseDid(raw: string | undefined): string | undefined | 'invalid' {
  if (raw === undefined || raw === '') return undefined;
  return raw.length <= MAX_DID_LENGTH && /^did:jwk:[A-Za-z0-9_-]+$/.test(raw) ? raw : 'invalid';
}

/** Same normalization a mandate counterparty gets (the Seal's `canonicalOrigin`). */
function parseShopOrigin(raw: string | undefined): string | undefined | typeof SHOP_ORIGIN_INVALID {
  if (raw === undefined || raw === '') return undefined;
  const origin = canonicalOrigin(raw);
  return origin.ok ? origin.value : SHOP_ORIGIN_INVALID;
}

function ownerErrorOf(error: ConfigError): ConfigError {
  return error.code === 'config_missing' || error.code === 'relay_origin_insecure'
    ? error
    : { code: 'config_invalid', ...(error.names !== undefined ? { names: error.names } : {}) };
}

/** Validates the merged variables. Pure. The base tier decides success; the owner tier only fills `owner`. */
export function loadPayConfig(merged: Readonly<Record<string, string>>): ConfigResult<PayConfig> {
  const tool = parseSeconds(merged[VAR_PAY_TOOL_TIMEOUT_SECONDS], MAX_TOOL_TIMEOUT_SECONDS, DEFAULT_TOOL_TIMEOUT_SECONDS);
  const approval = parseSeconds(merged[VAR_PAY_APPROVAL_SECONDS], MAX_APPROVAL_SECONDS, undefined);
  const invalid: string[] = [];
  if (tool === 'invalid') invalid.push(VAR_PAY_TOOL_TIMEOUT_SECONDS);
  if (approval === 'invalid') invalid.push(VAR_PAY_APPROVAL_SECONDS);
  const revocationsUrl = parseBaseUrl(merged[VAR_REVOCATIONS_URL]);
  const registryDid = parseDid(merged[VAR_REGISTRY_DID]);
  if (revocationsUrl === 'invalid') invalid.push(VAR_REVOCATIONS_URL);
  if (registryDid === 'invalid') invalid.push(VAR_REGISTRY_DID);
  const shopOrigin = parseShopOrigin(merged[VAR_SHOP_ORIGIN]);


  const base = loadGuardConfig({ ...merged, ...OWNER_PLACEHOLDERS });
  if (!base.ok) {
    const names = [...(base.error.names ?? []), ...invalid];
    return { ok: false, error: { code: base.error.code, ...(names.length > 0 ? { names } : {}) } };
  }
  if (
    invalid.length > 0 ||
    tool === 'invalid' ||
    tool === undefined ||
    approval === 'invalid' ||
    revocationsUrl === 'invalid' ||
    registryDid === 'invalid'
  ) {
    return { ok: false, error: { code: 'config_invalid', names: invalid } };
  }

  const owner = loadGuardConfig(merged);
  const b = base.value;
  const baseConfig: PayBaseConfig = {
    dev: b.dev,
    retryCooldownSeconds: b.retryCooldownSeconds,
    denialBurst: b.denialBurst,
    ...(b.agentStore !== undefined ? { agentStore: b.agentStore } : {}),
    ...(b.revocationsPath !== undefined ? { revocationsPath: b.revocationsPath } : {}),
    ...(b.logPath !== undefined ? { logPath: b.logPath } : {}),
  };
  return {
    ok: true,
    value: {
      base: baseConfig,
      owner: owner.ok ? owner.value : undefined,
      ownerError: owner.ok ? undefined : ownerErrorOf(owner.error),
      toolTimeoutSeconds: tool,
      approvalSeconds: approval,
      deadlineSeconds: approvalDeadlineSeconds(tool, approval),
      revocationsUrl,
      registryDid,
      shopOrigin,
      secrets: owner.ok ? [owner.value.telegramBotToken, owner.value.telegramChatId] : [],
    },
  };
}

/** What the `ask` path needs: the owner settings and at least `MIN_ASK_SECONDS` of deadline. */
export type AskAvailability =
  | { readonly ok: true; readonly owner: GuardConfig; readonly deadlineSeconds: number }
  | { readonly ok: false; readonly code: 'config_missing' | 'config_invalid' | 'relay_origin_insecure' | 'time_budget'; readonly names?: readonly string[] };

/** Owner settings are checked first (a setup problem), then the time budget. */
export function askAvailability(config: PayConfig): AskAvailability {
  if (config.owner === undefined) {
    const error = config.ownerError ?? { code: 'config_missing' as const };
    const code = error.code === 'config_invalid' || error.code === 'relay_origin_insecure' ? error.code : 'config_missing';
    return { ok: false, code, ...(error.names !== undefined ? { names: error.names } : {}) };
  }
  if (config.deadlineSeconds < MIN_ASK_SECONDS) return { ok: false, code: 'time_budget' };
  return { ok: true, owner: config.owner, deadlineSeconds: config.deadlineSeconds };
}

export interface LoadPayConfigDeps {
  readonly fs: Pick<Fs, 'readFile' | 'exists' | 'cwd' | 'homedir' | 'platform'>;
  readonly proc: Pick<Process, 'env'>;
}

/** Edge: reads the Guard_Env_File, merges it with the process environment (the environment wins) and validates. */
export async function loadPayConfigFromSources(deps: LoadPayConfigDeps): Promise<ConfigResult<PayConfig>> {
  const sources = await loadEnvSources({ fs: deps.fs, env: (name) => deps.proc.env(name) });
  if (!sources.ok) return sources;
  const merged: Record<string, string> = mergeConfigSources(sources.value.fileValues, (name) => deps.proc.env(name));
  // The Guard's variable list is pinned and the Guard never reads these two, so the pay tool merges them itself
  // with the same rules: the environment wins, an empty value counts as unset.
  for (const name of [VAR_REVOCATIONS_URL, VAR_REGISTRY_DID, VAR_SHOP_ORIGIN]) {
    const fromEnv = deps.proc.env(name);
    const fromFile = Object.prototype.hasOwnProperty.call(sources.value.fileValues, name) ? sources.value.fileValues[name] : undefined;
    const value = fromEnv !== undefined && fromEnv !== '' ? fromEnv : fromFile;
    if (value !== undefined && value !== '') merged[name] = value;
  }
  return loadPayConfig(merged);
}
