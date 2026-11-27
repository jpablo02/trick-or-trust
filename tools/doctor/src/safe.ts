/**
 * Safe output: the only place where printable text is written.
 *
 * `SafeDetail` and `FixLine` are branded strings that only the constructors in this
 * module create. Free text from files, exceptions or network responses can never
 * enter one. The catalogs below are complete so later modules reuse entries.
 */

export type SafeDetail = string & { readonly __safe: 'detail' };
export type FixLine = string & { readonly __safe: 'fix' };
export type SafeName = string & { readonly __safe: 'name' };

const asDetail = (s: string): SafeDetail => s as SafeDetail;
const asFix = (s: string): FixLine => s as FixLine;
const asName = (s: string): SafeName => s as SafeName;

export const OTHER_NAME = '<other>' as SafeName;
export const OTHER_PATH = '<path>';

/** Names of the formats a Check may report as "format ok" or "bad format". */
export const FORMAT_NAMES = {
  p256PrivateJwk: 'P-256 private JWK',
  githubClientId: 'GitHub client id',
  githubClientSecret: 'GitHub client secret',
  telegramToken: 'Telegram bot token',
  telegramChatId: 'Telegram chat id',
  origin: 'http(s) origin',
  originList: 'list of http(s) origins',
  httpUrl: 'http(s) URL',
} as const;
export type FormatName = keyof typeof FORMAT_NAMES;

/** Printable details. Every text is fixed; none has a placeholder. */
export const MESSAGES = {
  // Generic
  ok: 'ok',
  unexpected: 'The check failed unexpectedly',
  hidden: 'Detail hidden to protect a secret',
  usage: 'Usage: pnpm ttt-doctor [--online]',
  notChecked: 'Not checked',
  timeout: 'No answer within 5 seconds',
  unreachable: 'Not reachable',
  missingFile: 'File not found',
  unreadableFile: 'File cannot be read (too large or not text)',
  noGit: 'git is not available or this is not a git work tree',
  fixFileFirst: 'Skipped: the settings file must be fixed first',
  fixKeyFirst: 'Skipped: the agent key must be fixed first',
  fileExists: 'File exists',
  fileMissing: 'File is missing',
  ignored: 'Ignored by git',
  notIgnored: 'Not ignored by git',
  ignoreUnknown: 'Cannot confirm that git ignores the file',
  // Tools and build
  nodeOk: 'Node.js 22 or newer',
  nodeOld: 'Node.js is older than 22',
  pnpmOk: 'pnpm runs',
  noPnpm: 'pnpm did not run',
  buildOk: 'Build output found',
  buildMissing: 'Build output is missing',
  // Registry
  badKeyFormat: 'REGISTRY_KEY is not a P-256 private JWK',
  keyUnreadable: 'REGISTRY_KEY cannot be read',
  githubIdMissing: 'GITHUB_CLIENT_ID is missing',
  githubIdBad: 'GITHUB_CLIENT_ID has the wrong format',
  githubSecretMissing: 'GITHUB_CLIENT_SECRET is missing',
  githubSecretBad: 'GITHUB_CLIENT_SECRET has the wrong format',
  baseUrlBad: 'PUBLIC_BASE_URL is not an http(s) origin without path',
  registryOriginsMissing: 'REGISTRY_ALLOWED_ORIGINS does not list the Wallet origin',
  originsOk: 'Origin list contains the expected origin',
  // Wallet
  didMatch: 'VITE_REGISTRY_DID matches REGISTRY_KEY',
  didMismatch: 'VITE_REGISTRY_DID does not match REGISTRY_KEY',
  didMissing: 'VITE_REGISTRY_DID is missing',
  walletOriginMismatch: 'VITE_REGISTRY_ORIGIN differs from the origin of PUBLIC_BASE_URL',
  walletOriginOk: 'VITE_REGISTRY_ORIGIN matches PUBLIC_BASE_URL',
  demoHostsMissing: 'VITE_DEMO_HOSTS does not list the Relay origin',
  // Relay
  relayOriginsMissing: 'RELAY_ALLOWED_ORIGINS does not list the Wallet origin',
  // Secret scan
  scanClean: 'No secret-shaped value found in unignored files',
  scanFound: 'Secret-shaped values found in unignored files',
  // Guard settings
  guardEnvOk: 'guard.env is readable',
  guardEnvUnparseable: 'guard.env has a line the Guard would reject',
  guardEnvInsideGit: 'guard.env is inside a git work tree',
  guardEnvOutsideGit: 'guard.env is outside every git work tree',
  relayOriginBad: 'TTT_RELAY_ORIGIN is missing or not an http(s) origin',
  walletUrlBad: 'TTT_WALLET_URL is missing or not an http(s) URL',
  telegramTokenBad: 'TTT_TELEGRAM_BOT_TOKEN is missing or has the wrong format',
  telegramChatBad: 'TTT_TELEGRAM_CHAT_ID is missing or not a numeric id',
  workspaceRootBad: 'TTT_WORKSPACE_ROOT is missing, not a directory, or still the example value',
  workspaceRootOk: 'TTT_WORKSPACE_ROOT is an existing directory',
  devFlagBad: 'TTT_GUARD_DEV is not 1 for a local Relay origin',
  devFlagOk: 'TTT_GUARD_DEV is 1',
  devFlagNotNeeded: 'Not needed: the Relay origin is not local',
  // Agent
  agentKeyOk: 'Agent key can be read',
  agentKeyBad: 'Agent key cannot be read',
  protectionStrong: 'Protection level: strong',
  protectionWeak: 'Protection level: weak',
  protectionModeOnly: 'Protection level: mode-only',
  protectionUnknown: 'Protection level is unknown',
  bindingValid: 'Binding is valid',
  bindingExpiresSoon: 'Binding expires within 7 days',
  expiryOk: 'Binding has more than 7 days left or no expiry date',
  expiryNoBinding: 'No valid binding to check',
  bindingNotValid: 'Binding is not valid',
  bindingNone: 'No binding found',
  bindingUnreadable: 'Binding cannot be read',
  // Hooks
  hooksFileOk: 'hooks.json is valid JSON',
  hooksFileBad: 'hooks.json is missing or not valid JSON',
  hooksSetOk: 'All six Guard hooks are present once',
  hooksMissing: 'Missing Guard hooks',
  hooksDuplicated: 'Duplicated Guard hooks',
  hooksExtraNone: 'No extra Guard hooks',
  hooksExtra: 'Guard hooks outside the set',
  hooksEnabledOk: 'All Guard hooks are enabled',
  hooksDisabled: 'Disabled Guard hooks',
  hooksFlagsOk: 'All Guard hooks have the right flag',
  hooksBadFlags: 'Guard hooks with a wrong command or flag',
  hooksPathOk: 'All Guard hooks point to this checkout',
  hooksForeignPath: 'Guard hooks that point to another checkout',
  hooksMissingFile: 'Guard hooks that point to a missing file',
  staleOk: 'Crew hooks are not older than the running gateway',
  staleWarn: 'Crew may still use old hooks: quit it from the tray and start it again',
  staleUnknown: 'Could not tell whether Crew runs old hooks',
  // Agent payments (Pay_Key, Mandate_Store, ledger, registration)
  payKeyOk: 'Pay_Key found',
  payKeyMissing: 'Pay_Key not found (agent payments are not set up)',
  payKeyBad: 'Pay_Key file is unreadable or malformed',
  payKeyDpapi: 'Pay_Key protection: dpapi',
  payKeyPlainFile: 'Pay_Key protection: plain file (mode 0600)',
  payKeyPlainFileWeak: 'Pay_Key protection: plain file, not encrypted',
  payKeyUnknown: 'Pay_Key protection is unknown',
  payStoreUnknown: 'Agent store location is not an absolute path',
  payMandatesNone: 'Mandate_Store has no mandates yet',
  payMandatesBad: 'Mandate_Store is unreadable or malformed',
  payLedgerNone: 'No spend ledger yet (nothing was paid)',
  payLedgerBad: 'Spend ledger is unreadable or malformed',
  payRegistered: 'ttt-pay is registered as an MCP server',
  payRegisteredNone: 'ttt-pay is not registered as an MCP server',
  payRegisteredWrong: 'ttt-pay is registered but does not run ttt-pay.js',
  payRegisteredWorkspace: 'Registered in the workspace settings',
  payRegisteredUser: 'Registered in the user settings',
  payHookClear: 'No Guard matcher matches the Pay_Tool',
  payHookMatched: 'A Guard matcher matches the Pay_Tool, so every payment would ask for a signature',
  payHooksIntact: 'The six Guard hooks are intact',
  payHooksShippedChanged: 'The shipped Guard hooks file does not hold the six expected matchers',
  payHooksBroken: 'Guard hooks are not intact',
  // Online
  registryReachable: 'Registry answers',
  registryDidOk: 'Registry DID matches VITE_REGISTRY_DID',
  registryDidMismatch: 'Registry DID does not match VITE_REGISTRY_DID',
  registryDidUnavailable: 'VITE_REGISTRY_DID is not available to compare',
  registryAnswerBad: 'Registry answer has no usable DID',
  relayCorsOk: 'Relay allows the Wallet origin',
  relayCorsBad: 'Relay does not allow the Wallet origin',
  walletUp: 'Wallet dev server answers',
  telegramOk: 'Telegram accepts the bot token',
  telegramUnavailable: 'No usable bot token to ask Telegram',
  // Last decisions
  decisionsNone: 'No Guard decision found',
  decisionsFound: 'Last Guard decisions',
} as const;
export type MessageId = keyof typeof MESSAGES;

/** Fix lines. `{name}` is replaced by a SafeName given to `fix`. */
export const FIXES = {
  // Generic
  build: 'Run "pnpm build".',
  buildFirst: 'Run "pnpm build" first.',
  runOnline: 'Run "pnpm ttt-doctor --online" with the services started.',
  installNode: 'Install Node.js 22 LTS or newer.',
  installPnpm: 'Install pnpm and make sure it is on your PATH.',
  installGit: 'Install git and run the Doctor from a clone of the repository.',
  fixFileFirst: 'Fix the settings file that is reported above first.',
  ignoreFile: 'Make sure git ignores {name} (see .gitignore), then run the Doctor again.',
  // Registry
  copyRegistryEnv: 'Copy apps/registry/.env.example to apps/registry/.env.',
  registryKey:
    'Run "node scripts/gen-registry-key.mjs" and paste the key line into apps/registry/.env.',
  githubId:
    'Set GITHUB_CLIENT_ID in apps/registry/.env from your GitHub OAuth app (docs/local-e2e.md, step 3).',
  githubSecret:
    'Set GITHUB_CLIENT_SECRET in apps/registry/.env from your GitHub OAuth app (docs/local-e2e.md, step 3).',
  baseUrl:
    'Set PUBLIC_BASE_URL in apps/registry/.env to an origin such as http://localhost:8787, with no path and no trailing slash.',
  registryOrigins:
    'Add http://localhost:5173 to REGISTRY_ALLOWED_ORIGINS in apps/registry/.env and restart the Registry.',
  // Wallet
  copyWalletEnv: 'Copy apps/wallet/.env.example to apps/wallet/.env.local.',
  walletDid:
    'Copy the DID printed by gen-registry-key.mjs into apps/wallet/.env.local and restart the Wallet dev server.',
  fixKeyFirst: 'Fix REGISTRY_KEY first.',
  walletRegistryOrigin:
    'Set VITE_REGISTRY_ORIGIN in apps/wallet/.env.local to the origin of PUBLIC_BASE_URL and restart the Wallet dev server.',
  walletDemoHosts:
    'Add http://localhost:8788 to VITE_DEMO_HOSTS in apps/wallet/.env.local and restart the Wallet dev server.',
  // Relay
  copyRelayEnv: 'Copy apps/relay/.env.example to apps/relay/.env.',
  relayOrigins:
    'Add http://localhost:5173 to RELAY_ALLOWED_ORIGINS in apps/relay/.env and restart the Relay.',
  // Secret scan
  secretsScan:
    'Remove the secret from the listed file, rotate it, and keep real secrets only in git-ignored files.',
  // Guard settings
  guardEnvFile: 'Create guard.env in your user folder (docs/local-e2e.md, step 10).',
  guardEnvOutsideGit:
    'Move guard.env out of the git work tree, to ~/.trick-or-trust/guard.env (docs/local-e2e.md, step 10).',
  guardRelayOrigin:
    'Set TTT_RELAY_ORIGIN in guard.env to the Relay origin, for example http://localhost:8788 (docs/local-e2e.md, step 10).',
  guardWalletUrl:
    'Set TTT_WALLET_URL in guard.env to the Wallet URL, for example http://localhost:5173 (docs/local-e2e.md, step 10).',
  guardTelegramToken:
    'Set TTT_TELEGRAM_BOT_TOKEN in guard.env to the token from @BotFather (docs/local-e2e.md, step 10).',
  guardTelegramChat:
    'Send your bot a new message, then set TTT_TELEGRAM_CHAT_ID in guard.env (docs/local-e2e.md, step 10).',
  guardWorkspaceRoot:
    'Set TTT_WORKSPACE_ROOT in guard.env to the path of this checkout (docs/local-e2e.md, step 10).',
  guardDevFlag:
    'Set TTT_GUARD_DEV=1 in guard.env for a local Relay (docs/local-e2e.md, step 10).',
  // Agent
  agentInit: 'Run "ttt-agent init".',
  agentProtect: 'Run "ttt-agent protect".',
  agentBind: 'Run "ttt-agent bind".',
  agentBindAgain: 'Run "ttt-agent bind" again.',
  // Hooks
  hooksFile:
    'Write ~/.kiro/crew/hooks.json as shown in docs/local-e2e.md, step 12a, with Crew quit.',
  hooksSet:
    'Make hooks.json hold each of the six Guard hooks exactly once (docs/local-e2e.md, step 12a).',
  hooksExtra:
    'Remove the extra Guard hooks from hooks.json (docs/local-e2e.md, step 12a).',
  hooksEnabled: 'Set "enabled": true on every Guard hook in hooks.json (docs/local-e2e.md, step 12a).',
  hooksFlags:
    'Use --assume-sensitive or --check-paths=<matcher> as shown in docs/local-e2e.md, step 12a.',
  guardRoot:
    'Set GUARD_ROOT to this checkout and write hooks.json again (docs/local-e2e.md, step 12a, GUARD_ROOT), with Crew quit.',
  staleRestart: 'Quit Crew from the tray and start it again.',
  // Online
  startRegistry: 'Start the Registry: pnpm --filter @trick-or-trust/registry start',
  startRelay: 'Start the Relay: pnpm --filter @trick-or-trust/relay start',
  startWallet: 'Start the Wallet: pnpm --filter @trick-or-trust/wallet dev',
  registryDidSync:
    'Copy the Registry DID into VITE_REGISTRY_DID in apps/wallet/.env.local and restart the Wallet dev server.',
  relayCors: 'Add the Wallet origin to RELAY_ALLOWED_ORIGINS in apps/relay/.env and restart the Relay.',
  telegramToken:
    'Check TTT_TELEGRAM_BOT_TOKEN in guard.env and your network connection (docs/local-e2e.md, step 10).',
  // Agent payments
  payKeygen: 'Run "ttt-pay keygen" to create the Pay_Key.',
  payKeyAgain: 'Check pay-key.json in the agent store, or run "ttt-pay keygen" again after moving the old file.',
  payStore: 'Set TTT_AGENT_STORE to an absolute path, or unset it to use ~/.trick-or-trust/agent.',
  payMandates: 'Run "ttt-pay mandate receive" for a new mandate, and keep mandates.json only as ttt-pay writes it.',
  payLedger: 'Keep payment-spend.json only as ttt-pay writes it; do not edit it by hand.',
  payRegister:
    'Register ttt-pay in .kiro/settings/mcp.json or ~/.kiro/settings/mcp.json with command "node" and args ["<checkout>/packages/pay/dist/bin/ttt-pay.js", "serve"].',
  payRename:
    'Register the Pay_Server under the name "ttt-pay", or fix the hooks so no matcher matches the Pay_Tool title.',
  payHooks:
    'Restore packages/guard/hooks/crew-hooks.json from git and write the Crew hooks again (docs/local-e2e.md, step 12a).',
  // Last decisions
  logRun: 'Run an action in Crew and check again.',
} as const;
export type FixId = keyof typeof FIXES;

// ---------------------------------------------------------------------------
// safeName
// ---------------------------------------------------------------------------

const SAFE_NAME = /^[A-Za-z0-9_@./*-]{1,40}$/;
const HEX_40 = /^[0-9a-f]{40}$/i;

/** Keeps a short, plain name; anything else (or anything secret-shaped) becomes `<other>`. */
export function safeName(raw: string): SafeName {
  if (typeof raw !== 'string' || !SAFE_NAME.test(raw) || HEX_40.test(raw)) return OTHER_NAME;
  return asName(raw);
}

/** Keeps a relative file path for a scan finding; anything unusual becomes `<path>`. */
const SAFE_PATH = /^[A-Za-z0-9_@./ ()+~-]{1,200}$/;
function safePath(raw: string): string {
  if (typeof raw !== 'string' || !SAFE_PATH.test(raw) || /[0-9a-f]{40}/i.test(raw)) return OTHER_PATH;
  return raw;
}

// ---------------------------------------------------------------------------
// Detail constructors
// ---------------------------------------------------------------------------

const DECISIONS = new Set(['allow', 'deny']);
const SCAN_KINDS = new Set(['p256-private-jwk', 'github-client-secret', 'telegram-bot-token']);
const PROTECTION = new Set(['strong', 'weak', 'mode-only']);

export const detail = {
  ok: (): SafeDetail => asDetail(MESSAGES.ok),
  /** "ok, 40 characters" */
  length: (n: number): SafeDetail =>
    Number.isSafeInteger(n) && n >= 0 ? asDetail(`ok, ${n} characters`) : asDetail(MESSAGES.hidden),
  /** "format ok: P-256 private JWK" */
  format: (name: FormatName): SafeDetail => asDetail(`format ok: ${FORMAT_NAMES[name]}`),
  fixed: (id: MessageId): SafeDetail => asDetail(MESSAGES[id]),
  /** "HTTP 503" */
  status: (code: number): SafeDetail =>
    Number.isInteger(code) && code >= 100 && code <= 599
      ? asDetail(`HTTP ${code}`)
      : asDetail('HTTP error'),
  /** Optional fixed prefix, then the names: "Missing Guard hooks: fs_read, grep" */
  names: (names: readonly SafeName[], prefix?: MessageId): SafeDetail => {
    const list = names.length === 0 ? '-' : names.join(', ');
    return asDetail(prefix === undefined ? list : `${MESSAGES[prefix]}: ${list}`);
  },
  /** "expires 2026-11-30" for the binding expiry; anything else is hidden. */
  expires: (isoDate: string): SafeDetail => {
    const m = /^(\d{4}-\d{2}-\d{2})(?:T[0-9:.]+Z?)?$/.exec(isoDate);
    return m ? asDetail(`${MESSAGES.bindingValid}, expires ${m[1]}`) : asDetail(MESSAGES.bindingValid);
  },
  /** "Binding expires within 7 days, expires 2026-11-30"; the date is shown only if well formed. */
  expiresSoon: (isoDate: string): SafeDetail => {
    const m = /^(\d{4}-\d{2}-\d{2})(?:T[0-9:.]+Z?)?$/.exec(isoDate);
    return m
      ? asDetail(`${MESSAGES.bindingExpiresSoon}, expires ${m[1]}`)
      : asDetail(MESSAGES.bindingExpiresSoon);
  },
  /** "Mandate_Store has 3 mandates"; anything but a small count is hidden. */
  payMandates: (n: number): SafeDetail =>
    Number.isSafeInteger(n) && n >= 0 && n <= 1000
      ? asDetail(`Mandate_Store has ${n} ${n === 1 ? 'mandate' : 'mandates'}`)
      : asDetail(MESSAGES.hidden),
  /** "Spend ledger has 3 entries"; anything but a small count is hidden. */
  payLedger: (n: number): SafeDetail =>
    Number.isSafeInteger(n) && n >= 0 && n <= 1000
      ? asDetail(`Spend ledger has ${n} ${n === 1 ? 'entry' : 'entries'}`)
      : asDetail(MESSAGES.hidden),
  /** Protection level as fixed text. */
  protection: (level: string): SafeDetail => {
    if (!PROTECTION.has(level)) return asDetail(MESSAGES.protectionUnknown);
    return asDetail(`Protection level: ${level}`);
  },
  /** Sub-line for the last decisions: "12:30:01 allow execute_bash". */
  decision: (time: string, decision: string, tool: SafeName): SafeDetail =>
    /^\d{2}:\d{2}:\d{2}$/.test(time) && DECISIONS.has(decision)
      ? asDetail(`${time} ${decision} ${tool}`)
      : asDetail(MESSAGES.hidden),
  /** Sub-line for a scan finding: path and kind only. */
  finding: (relPath: string, kind: string): SafeDetail =>
    SCAN_KINDS.has(kind) ? asDetail(`${safePath(relPath)}: ${kind}`) : asDetail(MESSAGES.hidden),
};

// ---------------------------------------------------------------------------
// Fix lines
// ---------------------------------------------------------------------------

/** Builds a fix line from the catalog; `{name}` placeholders take SafeName values only. */
export function fix(id: FixId, vars: Readonly<Record<string, SafeName>> = {}): FixLine {
  const text = FIXES[id].replace(/\{(\w+)\}/g, (_m, key: string) => vars[key] ?? OTHER_NAME);
  return asFix(text);
}
