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
export const VAR_POLICY = 'TTT_GUARD_POLICY';
export const VAR_REVOCATIONS = 'TTT_GUARD_REVOCATIONS';
export const VAR_LOG = 'TTT_GUARD_LOG';
export const VAR_WORKSPACE_ROOT = 'TTT_WORKSPACE_ROOT';
export const VAR_DEV = 'TTT_GUARD_DEV';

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
}
