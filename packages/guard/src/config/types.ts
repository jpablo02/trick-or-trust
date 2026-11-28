import type { DenyCode } from '../core/deny.js';

/** A configuration failure: a deny code plus optional variable names (never values). */
export interface ConfigError {
  readonly code: DenyCode;
  readonly names?: readonly string[];
}

export type ConfigResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: ConfigError };

export const ENV_FILE_VAR = 'TTT_GUARD_ENV_FILE';
export const MAX_ENV_FILE_BYTES = 64 * 1024;
export const MAX_STORE_PATH_LENGTH = 4096;

export const VAR_RELAY_ORIGIN = 'TTT_RELAY_ORIGIN';
export const VAR_WALLET_URL = 'TTT_WALLET_URL';
export const VAR_BOT_TOKEN = 'TTT_TELEGRAM_BOT_TOKEN';
export const VAR_CHAT_ID = 'TTT_TELEGRAM_CHAT_ID';
export const VAR_AGENT_STORE = 'TTT_AGENT_STORE';
/** The only variables whose values are secret. Only these are redacted. Add a new secret key here and nowhere else. */
export const SECRET_KEYS = [VAR_BOT_TOKEN, VAR_CHAT_ID] as const;
export const VAR_POLICY = 'TTT_GUARD_POLICY';
export const VAR_REVOCATIONS = 'TTT_GUARD_REVOCATIONS';
export const VAR_LOG = 'TTT_GUARD_LOG';
export const VAR_WORKSPACE_ROOT = 'TTT_WORKSPACE_ROOT';
export const VAR_DEV = 'TTT_GUARD_DEV';
export const VAR_RETRY_COOLDOWN = 'TTT_GUARD_RETRY_COOLDOWN';
export const VAR_DENIAL_BURST = 'TTT_GUARD_DENIAL_BURST';
/** Read by the pay tool only (agent-payments). Known here so it may live in the Guard_Env_File; the Guard never reads it. */
export const VAR_PAY_APPROVAL_SECONDS = 'TTT_PAY_APPROVAL_SECONDS';
/** Read by the pay tool only (agent-payments). The Guard never reads it. */
export const VAR_PAY_TOOL_TIMEOUT_SECONDS = 'TTT_PAY_TOOL_TIMEOUT_SECONDS';

/** Seconds a denied action is refused without asking the Owner (also the burst window). */
export const DEFAULT_RETRY_COOLDOWN_SECONDS = 600;
export const MIN_RETRY_COOLDOWN_SECONDS = 1;
export const MAX_RETRY_COOLDOWN_SECONDS = 86400;
/** Active denials (any actions) that pause every new sensitive call. */
export const DEFAULT_DENIAL_BURST = 3;
export const MIN_DENIAL_BURST = 1;
export const MAX_DENIAL_BURST = 20;

/** Every variable that may come from the Guard_Env_File or the process environment. */
export const CONFIG_VARIABLES = [
  VAR_RELAY_ORIGIN,
  VAR_WALLET_URL,
  VAR_BOT_TOKEN,
  VAR_CHAT_ID,
  VAR_AGENT_STORE,
  VAR_POLICY,
  VAR_REVOCATIONS,
  VAR_LOG,
  VAR_WORKSPACE_ROOT,
  VAR_DEV,
  VAR_RETRY_COOLDOWN,
  VAR_DENIAL_BURST,
  VAR_PAY_APPROVAL_SECONDS,
  VAR_PAY_TOOL_TIMEOUT_SECONDS,
] as const;

export interface GuardConfig {
  readonly relayOrigin: string;
  readonly walletUrl: string;
  readonly telegramBotToken: string;
  readonly telegramChatId: string;
  readonly agentStore?: string;
  readonly policyPath?: string;
  readonly revocationsPath?: string;
  readonly logPath?: string;
  readonly workspaceRoot?: string;
  readonly dev: boolean;
  readonly retryCooldownSeconds: number;
  readonly denialBurst: number;
}
