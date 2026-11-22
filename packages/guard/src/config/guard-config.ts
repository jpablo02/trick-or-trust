import {
  DEFAULT_DENIAL_BURST,
  DEFAULT_RETRY_COOLDOWN_SECONDS,
  MAX_DENIAL_BURST,
  MAX_RETRY_COOLDOWN_SECONDS,
  MAX_STORE_PATH_LENGTH,
  MIN_DENIAL_BURST,
  MIN_RETRY_COOLDOWN_SECONDS,
  VAR_DENIAL_BURST,
  VAR_RETRY_COOLDOWN,
  VAR_AGENT_STORE,
  VAR_BOT_TOKEN,
  VAR_CHAT_ID,
  VAR_DEV,
  VAR_LOG,
  VAR_POLICY,
  VAR_RELAY_ORIGIN,
  VAR_REVOCATIONS,
  VAR_WALLET_URL,
  VAR_WORKSPACE_ROOT,
  type ConfigResult,
  type GuardConfig,
} from './types.js';

function parseUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

function isLocalhost(url: URL): boolean {
  return url.protocol === 'http:' && url.hostname === 'localhost';
}

/** Optional whole-number setting: unset or empty gives the default; anything outside the range is invalid. */
function parseCount(raw: string | undefined, pattern: RegExp, min: number, max: number, fallback: number): number | undefined {
  if (raw === undefined || raw === '') return fallback;
  if (!pattern.test(raw)) return undefined;
  const n = Number(raw);
  return n >= min && n <= max ? n : undefined;
}

/**
 * Validates the merged variables (Req 13.2, 13.3). Every missing or invalid variable is reported once
 * in a single error. `workspaceRoot` is the already resolved root (see `resolveWorkspaceRoot`).
 */
export function loadGuardConfig(
  merged: Readonly<Record<string, string>>,
  workspaceRoot?: string,
): ConfigResult<GuardConfig> {
  const missing: string[] = [];
  const invalid: string[] = [];
  let insecure = false;
  const dev = merged[VAR_DEV] === '1';
  if (merged[VAR_DEV] !== undefined && merged[VAR_DEV] !== '1' && merged[VAR_DEV] !== '0') invalid.push(VAR_DEV);

  const need = (name: string): string | undefined => {
    const v = merged[name];
    if (v === undefined || v === '') {
      missing.push(name);
      return undefined;
    }
    return v;
  };

  const relayRaw = need(VAR_RELAY_ORIGIN);
  let relayOrigin = '';
  if (relayRaw !== undefined) {
    const url = parseUrl(relayRaw);
    const hasExtras =
      url !== undefined &&
      ((url.pathname !== '/' && url.pathname !== '') || url.search !== '' || url.hash !== '' || url.username !== '' || url.password !== '');
    if (url === undefined || hasExtras) invalid.push(VAR_RELAY_ORIGIN);
    else if (url.protocol === 'https:' || (dev && isLocalhost(url))) relayOrigin = url.origin;
    else if (url.protocol === 'http:') {
      insecure = true;
      invalid.push(VAR_RELAY_ORIGIN);
    } else invalid.push(VAR_RELAY_ORIGIN);
  }

  const walletRaw = need(VAR_WALLET_URL);
  let walletUrl = '';
  if (walletRaw !== undefined) {
    const url = parseUrl(walletRaw);
    if (url === undefined || (url.protocol !== 'https:' && url.protocol !== 'http:')) invalid.push(VAR_WALLET_URL);
    else walletUrl = walletRaw;
  }

  const telegramBotToken = need(VAR_BOT_TOKEN) ?? '';

  const chatRaw = need(VAR_CHAT_ID);
  let telegramChatId = '';
  if (chatRaw !== undefined) {
    if (/^-?\d{1,20}$/.test(chatRaw)) telegramChatId = chatRaw;
    else invalid.push(VAR_CHAT_ID);
  }

  const store = merged[VAR_AGENT_STORE];
  if (store !== undefined && store.length > MAX_STORE_PATH_LENGTH) invalid.push(VAR_AGENT_STORE);

  const retryCooldownSeconds = parseCount(
    merged[VAR_RETRY_COOLDOWN],
    /^\d{1,6}$/,
    MIN_RETRY_COOLDOWN_SECONDS,
    MAX_RETRY_COOLDOWN_SECONDS,
    DEFAULT_RETRY_COOLDOWN_SECONDS,
  );
  if (retryCooldownSeconds === undefined) invalid.push(VAR_RETRY_COOLDOWN);
  const denialBurst = parseCount(merged[VAR_DENIAL_BURST], /^\d{1,2}$/, MIN_DENIAL_BURST, MAX_DENIAL_BURST, DEFAULT_DENIAL_BURST);
  if (denialBurst === undefined) invalid.push(VAR_DENIAL_BURST);

  if (missing.length > 0 || invalid.length > 0 || retryCooldownSeconds === undefined || denialBurst === undefined) {
    const names = [...missing, ...invalid];
    const code =
      missing.length > 0
        ? 'config_missing'
        : insecure && invalid.length === 1
          ? 'relay_origin_insecure'
          : 'config_invalid';
    return { ok: false, error: { code, names } };
  }

  const config: GuardConfig = {
    relayOrigin,
    walletUrl,
    telegramBotToken,
    telegramChatId,
    dev,
    retryCooldownSeconds,
    denialBurst,
    ...(store !== undefined ? { agentStore: store } : {}),
    ...(merged[VAR_POLICY] !== undefined ? { policyPath: merged[VAR_POLICY] } : {}),
    ...(merged[VAR_REVOCATIONS] !== undefined ? { revocationsPath: merged[VAR_REVOCATIONS] } : {}),
    ...(merged[VAR_LOG] !== undefined ? { logPath: merged[VAR_LOG] } : {}),
    ...(workspaceRoot !== undefined
      ? { workspaceRoot }
      : merged[VAR_WORKSPACE_ROOT] !== undefined
        ? { workspaceRoot: merged[VAR_WORKSPACE_ROOT] }
        : {}),
  };
  return { ok: true, value: config };
}
