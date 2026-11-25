// Guard orchestration (design.md "Guard orchestration"). `runGuard` composes the pure core with the
// injected edges and returns the exit code. It never writes to stdout, and every failure denies.
import {
  createChallenge,
  InMemoryNonceStore,
  verifyChallengeDecline,
  verifyChallengeResponse,
  type Challenge,
  type PublicJwk,
} from '@trick-or-trust/seal';
import { loadBinding, type LoadedBinding } from './binding.js';
import {
  loadEnvSources,
  loadGuardConfig,
  mergeConfigSources,
  parseGuardArgs,
  resolveWorkspaceRoot,
  VAR_AGENT_STORE,
  VAR_LOG,
  VAR_WORKSPACE_ROOT,
  type ConfigResult,
  type EnvSources,
  type GuardArgs,
  type GuardConfig,
} from './config/index.js';
import { MIN_BUDGET_SECONDS, pollDeadline, timeBudgetSeconds } from './core/budget.js';
import { answerKind } from './core/answer.js';
import { classify, toolKind } from './core/classify.js';
import { isCoolingDown, isPaused } from './core/cooldown.js';
import { denyCodeForSealFailure, denyReason, redact, type DenyCode } from './core/deny.js';
import { parseHookInput, type HookInput } from './core/hook-input.js';
import { nextPollAction, type ErrorWindow } from './core/poll.js';
import { buildPurpose } from './core/purpose.js';
import { resolvePaths, type WorkspaceSource } from './core/resolve.js';
import { actionHash, loadDenials, recordDenial } from './cooldown.js';
import type { Dpapi, GuardDeps } from './deps.js';
import { createDpapi } from './dpapi.js';
import type { PathEnv } from './core/store-path.js';
import { mentionCheck, pathCheck, type StoreCheckCtx, type StoreVerdict } from './store-guard.js';
import type { Policy } from './policy/types.js';
import { installFatalHandlers } from './fatal.js';
import { appendDecisionLog, resolveLogPath, type LogLocation } from './log.js';
import { buildApprovalText, sendApproval } from './notifier.js';
import { resolveStoreDir } from './keystore.js';
import { DEFAULT_POLICY, loadPolicy } from './policy/index.js';
import { POLL_TIMEOUT_MS, pollResponse, postChallenge } from './relay-client.js';
import { readHookText } from './stdin.js';
import { buildApprovalLink } from './wire/index.js';
import { within } from './within.js';

/** The watchdog fires here, about 2 s before the 290 s hook limit (design.md). */
export const HARD_DEADLINE_MS = 288_000;
/** `verifyChallengeResponse` must answer within this time (Requirement 11). */
export const VERIFY_TIMEOUT_MS = 5000;
/** Written to stderr after an approved allow, once the decision is logged (Requirement 12). */
export const APPROVED_LINE = 'Approved in your Wallet. Go ahead.';
/** Smallest request timeout for a poll near the deadline (milliseconds). */
export const MIN_POLL_TIMEOUT_MS = 50;

type Outcome =
  | { readonly exit: 0 }
  | { readonly exit: 2; readonly code: DenyCode; readonly names?: readonly string[] | undefined };

type Step<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly outcome: Outcome };

/** What `finish` needs to write the log entry. Filled in as the flow learns it. */
interface State {
  sensitive: boolean;
  tool: string;
  /** Names of the tool_input fields (never values), for the decision log. */
  fields: string[];
  challengeId: string;
  secrets: string[];
  logLocation: LogLocation;
  actionHash?: string;
  /** Policy loaded by the classify step. Absent with --assume-sensitive (the default Policy applies). */
  policy?: Policy;
  storeDir?: string;
  cooldownMs?: number;
  /** True only after the Owner's answer verified (exit 0 from verifyAnswer). */
  approved: boolean;
}

interface Flow {
  readonly deps: GuardDeps;
  readonly startedAt: number;
  readonly state: State;
  /** Guard_Env_File values, read at most once per run. */
  readonly env: () => Promise<ConfigResult<EnvSources>>;
}

/** Denials that follow an Owner request. Only these start a cooldown. */
export const COOLDOWN_CODES: readonly DenyCode[] = [
  'owner_no_answer',
  'owner_declined',
  'signature_mismatch',
  'response_expired',
  'response_mismatch',
  'response_rejected',
];

const ALLOW: Outcome = { exit: 0 };
const deny = (code: DenyCode, names?: readonly string[]): Outcome => ({ exit: 2, code, names });
const stop = <T>(code: DenyCode, names?: readonly string[]): Step<T> => ({ ok: false, outcome: deny(code, names) });
const proceed = <T>(value: T): Step<T> => ({ ok: true, value });

function createFlow(deps: GuardDeps, startedAt: number): Flow {
  let sources: Promise<ConfigResult<EnvSources>> | undefined;
  const env = (): Promise<ConfigResult<EnvSources>> =>
    (sources ??= loadEnvSources({ fs: deps.fs, env: (n) => deps.proc.env(n) }));
  const logLocation: LogLocation = {
    logPath: deps.proc.env(VAR_LOG),
    agentStore: deps.proc.env(VAR_AGENT_STORE),
  };
  // Seed from the process environment first, so an early failure still redacts the token and chat id.
  const secrets: string[] = [];
  for (const name of ['TTT_TELEGRAM_BOT_TOKEN', 'TTT_TELEGRAM_CHAT_ID']) {
    const value = deps.proc.env(name);
    if (value !== undefined && value !== '') secrets.push(value);
  }
  return { deps, startedAt, env, state: { sensitive: false, tool: '', fields: [], challengeId: '', secrets, logLocation, approved: false } };
}

// ---- input ----------------------------------------------------------------------------------

async function readInput(flow: Flow): Promise<Step<HookInput>> {
  const text = await readHookText(flow.deps);
  if (!text.ok) return stop(text.code);
  const parsed = parseHookInput(text.text);
  if (!parsed.ok) {
    const field = parsed.error.field;
    return stop('input_invalid', field === undefined ? undefined : [field]);
  }
  return proceed(parsed.value);
}

// ---- classification ---------------------------------------------------------------------------

/** Workspace root for classification. Any failure marks it unresolved; the config step reports the cause. */
async function workspaceSource(flow: Flow, hook: HookInput, policy: Parameters<typeof toolKind>[1]): Promise<WorkspaceSource> {
  const kind = toolKind(hook.toolName, policy);
  if (kind !== 'file_write' && kind !== 'shell') return { kind: 'cwd' };
  const sources = await flow.env();
  if (!sources.ok) return { kind: 'unresolved' };
  const { fs, proc } = flow.deps;
  const merged = mergeConfigSources(sources.value.fileValues, (n) => proc.env(n));
  const root = await resolveWorkspaceRoot({
    value: merged[VAR_WORKSPACE_ROOT],
    cwd: fs.cwd(),
    isDirectory: (p) => fs.isDirectory(p),
    platform: fs.platform(),
  });
  return root.ok ? { kind: 'configured', path: root.value } : { kind: 'unresolved' };
}

/** `true` when the call is sensitive, with the already loaded Policy. */
async function isSensitive(flow: Flow, hook: HookInput, policy: Policy): Promise<boolean> {
  const source = await workspaceSource(flow, hook, policy);
  const resolved = await resolvePaths(flow.deps.fs, hook, policy, source);
  return classify(hook, policy, resolved) === 'sensitive';
}

// ---- key store checks -------------------------------------------------------------------------

/** DPAPI for V2 keys: the injected one, else one built from the runner, else none. */
function dpapiOf(deps: GuardDeps): Dpapi | undefined {
  if (deps.dpapi !== undefined) return deps.dpapi;
  return deps.runner === undefined ? undefined : createDpapi(deps.runner, deps.proc.env('SystemRoot'));
}

/** Variables `expandHome` reads. */
function pathEnvOf(flow: Flow): PathEnv {
  const { proc } = flow.deps;
  return { USERPROFILE: proc.env('USERPROFILE'), HOME: proc.env('HOME') };
}

/** Turns a verdict into an outcome. A denial marks the call as logged (tool name and decision only). */
function storeOutcome(flow: Flow, verdict: StoreVerdict): Outcome | undefined {
  if (verdict.allow) return undefined;
  flow.state.sensitive = true;
  return deny(verdict.reason === 'timeout' ? 'internal_timeout' : 'key_store_off_limits');
}

/**
 * Builds the check context from the merged config. With `strict`, an unreadable Guard_Env_File is a
 * denial; otherwise the process environment alone decides (the sensitive flow reports it later).
 */
async function storeCtx(
  flow: Flow,
  hook: HookInput,
  declared: GuardArgs['checkPaths'],
  strict: boolean,
): Promise<Step<StoreCheckCtx>> {
  const { clock, fs, proc } = flow.deps;
  const sources = await flow.env();
  if (!sources.ok && strict) return stop(sources.error.code, sources.error.names);
  const merged = mergeConfigSources(sources.ok ? sources.value.fileValues : {}, (n) => proc.env(n));
  if (sources.ok) flow.state.logLocation = { logPath: merged[VAR_LOG], agentStore: merged[VAR_AGENT_STORE] };
  const workspace = merged[VAR_WORKSPACE_ROOT];
  return proceed({
    fs,
    clock,
    env: pathEnvOf(flow),
    storeDir: resolveStoreDir(fs, merged[VAR_AGENT_STORE]),
    workspaceRoot: workspace === undefined || workspace === '' ? undefined : workspace,
    declared,
    toolName: hook.toolName,
    toolInput: hook.toolInput,
  });
}

/** `--check-paths` mode: allow writes nothing; a denial has no side effect beyond one log line. */
async function pathCheckFlow(flow: Flow, hook: HookInput, args: GuardArgs): Promise<Outcome> {
  const ctx = await storeCtx(flow, hook, args.checkPaths, true);
  if (!ctx.ok) return ctx.outcome;
  return storeOutcome(flow, await pathCheck(ctx.value)) ?? ALLOW;
}

/** Denies a call whose text names the key store. Runs before classification. */
async function mentionStep(flow: Flow, hook: HookInput): Promise<Outcome | undefined> {
  const ctx = await storeCtx(flow, hook, undefined, false);
  if (!ctx.ok) return ctx.outcome;
  return storeOutcome(flow, await mentionCheck(ctx.value));
}

/**
 * Classifies the call. `--assume-sensitive` never opens the Policy file (Req 9.13) and checks mentions
 * for every call. Otherwise shell and write tools are checked for mentions with the loaded Policy.
 */
async function classifyStep(flow: Flow, args: GuardArgs, hook: HookInput): Promise<Step<boolean>> {
  if (args.assumeSensitive) {
    const denied = await mentionStep(flow, hook);
    return denied === undefined ? proceed(true) : { ok: false, outcome: denied };
  }
  const { fs, proc } = flow.deps;
  const policy = await loadPolicy({ policyArg: args.policyPath, env: (n) => proc.env(n), fs });
  if (!policy.ok) return stop('policy_invalid');
  flow.state.policy = policy.value;
  const kind = toolKind(hook.toolName, policy.value);
  if (kind === 'shell' || kind === 'file_write') {
    const denied = await mentionStep(flow, hook);
    if (denied !== undefined) return { ok: false, outcome: denied };
  }
  return proceed(await isSensitive(flow, hook, policy.value));
}

// ---- configuration and binding ----------------------------------------------------------------

async function loadConfig(flow: Flow): Promise<Step<GuardConfig>> {
  const { fs, proc } = flow.deps;
  const sources = await flow.env();
  if (!sources.ok) return stop(sources.error.code, sources.error.names);
  flow.state.secrets.push(...sources.value.secrets);
  const merged = mergeConfigSources(sources.value.fileValues, (n) => proc.env(n));
  flow.state.logLocation = { logPath: merged[VAR_LOG], agentStore: merged[VAR_AGENT_STORE] };
  const root = await resolveWorkspaceRoot({
    value: merged[VAR_WORKSPACE_ROOT],
    cwd: fs.cwd(),
    isDirectory: (p) => fs.isDirectory(p),
    platform: fs.platform(),
  });
  if (!root.ok) return stop(root.error.code, root.error.names);
  const config = loadGuardConfig(merged, root.value);
  if (!config.ok) return stop(config.error.code, config.error.names);
  flow.state.secrets.push(config.value.telegramBotToken, config.value.telegramChatId);
  return proceed(config.value);
}

async function loadOwnerBinding(flow: Flow, config: GuardConfig): Promise<Step<LoadedBinding>> {
  const { clock, fs } = flow.deps;
  const bound = await loadBinding({
    clock,
    fs,
    agentStore: config.agentStore,
    revocationsPath: config.revocationsPath,
    dpapi: dpapiOf(flow.deps),
  });
  return bound.ok ? proceed(bound.value) : stop(bound.code);
}

// ---- challenge --------------------------------------------------------------------------------

/** First string found in a few well-known `tool_input` fields. Used only for the purpose text. */
function purposeTarget(hook: HookInput): string {
  for (const field of ['command', 'path', 'file_path', 'filePath', 'target', 'url']) {
    const value = hook.toolInput[field];
    if (typeof value === 'string') return value;
  }
  return '';
}

function makeChallenge(flow: Flow, hook: HookInput, binding: LoadedBinding): Step<Challenge> {
  const { clock } = flow.deps;
  const budget = timeBudgetSeconds(flow.startedAt, clock.now());
  if (budget < MIN_BUDGET_SECONDS) return stop('time_budget');
  const purpose = redact(buildPurpose(hook.toolName, purposeTarget(hook)), flow.state.secrets);
  const created = createChallenge(
    { audience: binding.agentDid, purpose, lifetimeSeconds: Math.floor(budget) },
    { clock: () => clock.now() },
  );
  return created.ok ? proceed(created.value) : stop('internal_error');
}

/** Posts the Challenge and tells the Owner. Returns the Challenge_Id. */
async function publish(flow: Flow, config: GuardConfig, challenge: Challenge): Promise<Step<string>> {
  const { net } = flow.deps;
  const posted = await postChallenge(net, config.relayOrigin, challenge);
  if (!posted.ok) return stop(posted.code);
  flow.state.challengeId = posted.id;
  const link = buildApprovalLink(config.walletUrl, { relay: config.relayOrigin, id: posted.id });
  const text = buildApprovalText(challenge.purpose, link);
  const sent = await sendApproval(net, { botToken: config.telegramBotToken, chatId: config.telegramChatId, text });
  return sent === 'sent' ? proceed(posted.id) : stop(sent.code);
}

// ---- polling and verification -----------------------------------------------------------------

/** Waits for the Owner's answer. The first well-formed body is final (Requirement 11.8). */
async function awaitResponse(flow: Flow, config: GuardConfig, id: string, challenge: Challenge): Promise<Step<string>> {
  const { clock, net } = flow.deps;
  const deadline = pollDeadline(flow.startedAt, challenge.expiresAt);
  let window: ErrorWindow = { errorSince: undefined };
  for (;;) {
    if (clock.now() >= deadline) return stop('owner_no_answer');
    const timeoutMs = Math.max(MIN_POLL_TIMEOUT_MS, Math.min(POLL_TIMEOUT_MS, deadline - clock.now()));
    const answer = await pollResponse(net, config.relayOrigin, id, timeoutMs);
    // A poll cut at the deadline (timeout or abort) is "nobody answered", not a Relay fault.
    if (answer.kind === 'transport_error' && clock.now() >= deadline) return stop('owner_no_answer');
    const next = nextPollAction(answer, window, clock.now());
    if (next.action === 'deny') return stop(next.code);
    if (next.action === 'verify') {
      return answer.jws === undefined ? stop('relay_bad_answer') : proceed(answer.jws);
    }
    window = next.errorWindow;
    if (next.action === 'pause') await clock.sleep(next.ms);
  }
}

/** Verifies with the Guard's own Challenge, Owner_Key and Nonce_Store only (Requirement 7). */
async function verifyAnswer(flow: Flow, jws: string, challenge: Challenge, ownerKey: PublicJwk): Promise<Outcome> {
  const { clock } = flow.deps;
  const nonceStore = new InMemoryNonceStore();
  const verified = await within(clock, VERIFY_TIMEOUT_MS, () =>
    verifyChallengeResponse({ response: { jws }, challenge, ownerKey }, { clock: () => clock.now(), nonceStore }),
  );
  if (!verified.done) return deny('internal_timeout');
  return verified.value.ok ? ALLOW : deny(denyCodeForSealFailure(verified.value.reason));
}

/** Verifies a decline. A valid one denies at once. Anything else is ignored and the wait runs out. */
async function verifyDecline(flow: Flow, jws: string, challenge: Challenge, ownerKey: PublicJwk): Promise<Outcome> {
  const { clock } = flow.deps;
  const nonceStore = new InMemoryNonceStore();
  const verified = await within(clock, VERIFY_TIMEOUT_MS, () =>
    verifyChallengeDecline({ response: { jws }, challenge, ownerKey }, { clock: () => clock.now(), nonceStore }),
  ).catch(() => undefined);
  if (verified !== undefined && verified.done && verified.value.ok) return deny('owner_declined');
  const wait = pollDeadline(flow.startedAt, challenge.expiresAt) - clock.now();
  if (wait > 0) await clock.sleep(wait);
  return deny('owner_no_answer');
}

async function approve(flow: Flow, hook: HookInput, config: GuardConfig, binding: LoadedBinding): Promise<Outcome> {
  const challenge = makeChallenge(flow, hook, binding);
  if (!challenge.ok) return challenge.outcome;
  const id = await publish(flow, config, challenge.value);
  if (!id.ok) return id.outcome;
  const jws = await awaitResponse(flow, config, id.value, challenge.value);
  if (!jws.ok) return jws.outcome;
  if (answerKind(jws.value) === 'decline') return verifyDecline(flow, jws.value, challenge.value, binding.ownerKey);
  const verified = await verifyAnswer(flow, jws.value, challenge.value, binding.ownerKey);
  if (verified.exit === 0) flow.state.approved = true;
  return verified;
}

// ---- flow, watchdog and exit ------------------------------------------------------------------

/** Refuses a repeated or burst-paused call before the binding is read or the Owner is asked. */
async function checkDenials(flow: Flow, hook: HookInput, config: GuardConfig): Promise<Outcome | undefined> {
  const { clock, fs } = flow.deps;
  const { state } = flow;
  const policy = state.policy ?? DEFAULT_POLICY;
  state.actionHash = actionHash(hook.toolName, hook.toolInput, toolKind(hook.toolName, policy), policy);
  state.storeDir = resolveStoreDir(fs, config.agentStore);
  state.cooldownMs = config.retryCooldownSeconds * 1000;
  const records = await loadDenials(fs, state.storeDir);
  const now = clock.now();
  if (isPaused(records, now, state.cooldownMs, config.denialBurst)) return deny('owner_paused');
  if (isCoolingDown(records, state.actionHash, now, state.cooldownMs)) return deny('retry_cooldown');
  return undefined;
}

async function sensitiveFlow(flow: Flow, hook: HookInput): Promise<Outcome> {
  flow.state.sensitive = true;
  const config = await loadConfig(flow);
  if (!config.ok) return config.outcome;
  const refused = await checkDenials(flow, hook, config.value);
  if (refused !== undefined) return refused;
  const binding = await loadOwnerBinding(flow, config.value);
  if (!binding.ok) return binding.outcome;
  return approve(flow, hook, config.value, binding.value);
}

async function guardFlow(flow: Flow): Promise<Outcome> {
  const args = parseGuardArgs(flow.deps.proc.argv());
  if (!args.ok) return deny(args.error.code);
  const hook = await readInput(flow);
  if (!hook.ok) return hook.outcome;
  flow.state.tool = hook.value.toolName;
  flow.state.fields = Object.keys(hook.value.toolInput);
  if (args.value.checkPaths !== undefined) return pathCheckFlow(flow, hook.value, args.value);
  const sensitive = await classifyStep(flow, args.value, hook.value);
  if (!sensitive.ok) return sensitive.outcome;
  if (!sensitive.value) return ALLOW; // no config check, no network, no log (Req 9.11, 13.4)
  return sensitiveFlow(flow, hook.value);
}

/** Appends the decision entry. A failure turns any outcome into `log_unavailable` (Requirement 13.7). */
async function recordDecision(flow: Flow, outcome: Outcome): Promise<Outcome> {
  const { clock, fs } = flow.deps;
  const { state } = flow;
  const reason = outcome.exit === 2 ? redact(denyReason(outcome.code, outcome.names), state.secrets) : '';
  try {
    const path = resolveLogPath(state.logLocation, fs);
    const entry = {
      at: clock.now(),
      decision: outcome.exit === 0 ? ('allow' as const) : ('deny' as const),
      tool: state.tool,
      challengeId: state.challengeId,
      reason,
      fields: state.fields,
    };
    const logged = await appendDecisionLog(fs, path, entry, state.secrets);
    return logged.ok ? outcome : deny(logged.code);
  } catch {
    return deny('log_unavailable');
  }
}

/** Remembers a denial that followed an Owner request. A failed write is ignored. */
async function recordIfDenied(flow: Flow, outcome: Outcome): Promise<void> {
  const { state } = flow;
  if (!state.sensitive || outcome.exit !== 2 || !COOLDOWN_CODES.includes(outcome.code)) return;
  if (state.actionHash === undefined || state.storeDir === undefined || state.cooldownMs === undefined) return;
  const { clock, fs } = flow.deps;
  await recordDenial(fs, state.storeDir, state.actionHash, clock.now(), state.cooldownMs);
}

async function finish(flow: Flow, outcome: Outcome): Promise<0 | 2> {
  await recordIfDenied(flow, outcome).catch(() => undefined);
  const final = flow.state.sensitive ? await recordDecision(flow, outcome) : outcome;
  if (final.exit === 0) {
    if (flow.state.approved) {
      try {
        flow.deps.proc.stderr(`${APPROVED_LINE}\n`);
      } catch {
        // A stderr failure must not change the exit code.
      }
    }
    return 0;
  }
  flow.deps.proc.stderr(`${redact(denyReason(final.code, final.names), flow.state.secrets)}\n`);
  return 2;
}

/** Runs the Guard once and returns the exit code (0 allow, 2 deny). Never writes to stdout. */
export async function runGuard(deps: GuardDeps): Promise<0 | 2> {
  installFatalHandlers(deps.proc);
  const flow = createFlow(deps, deps.clock.now());
  const abort = new AbortController();
  const watchdog = deps.clock.sleep(HARD_DEADLINE_MS, abort.signal).then(
    (): Outcome => deny('internal_timeout'),
    (): Promise<never> => new Promise<never>(() => {}), // cancelled: never settles
  );
  const work = guardFlow(flow).catch((): Outcome => deny('internal_error'));
  try {
    return await finish(flow, await Promise.race([work, watchdog]));
  } finally {
    abort.abort();
  }
}
