// Edge of the key store check: resolves real paths through `Fs` and applies the pure logic in
// `core/store-path.ts`. Every failure path is "inside" (fail closed).
import type { ProtectedTool } from './config/args.js';
import type { Clock, Fs } from './deps.js';
import { identifyProtectedTool, stringsOf } from './core/tool-id.js';
import {
  expandHome,
  extractPathTokens,
  globReaches,
  isUnder,
  normalizePathText,
  splitGlob,
  stripDevicePrefix,
  textNamesPath,
  type PathEnv,
} from './core/store-path.js';
import { posix, win32 } from './path-ops.js';
import { within } from './within.js';

/** At most this many (string, base) candidates are resolved; more is denied. */
export const MAX_CANDIDATES = 64;
/** Time budget for resolving all candidates of one call. */
export const PATH_CHECK_BUDGET_MS = 450;
/** At most this many path tokens of a free-text call are resolved; more is denied. */
export const MAX_MENTION_TOKENS = 64;

export type StoreDenyReason =
  | 'invalid_input'
  | 'unknown_tool'
  | 'store_undetermined'
  | 'too_many_candidates'
  | 'timeout'
  | 'reaches_store'
  | 'mentions_store';

export type StoreVerdict = { readonly allow: true } | { readonly allow: false; readonly reason: StoreDenyReason };

export interface StoreForms {
  /** Normalized configured path and, when different, the normalized real path. */
  readonly forms: readonly string[];
  /** True when the store could not be resolved because of an error other than "does not exist". */
  readonly undetermined: boolean;
}

export interface Candidate {
  /** Normalized textual form and normalized real forms (one pair per base). */
  readonly forms: readonly string[];
  /** True when resolution hit an error other than `ENOENT`/`ENOTDIR`: the caller counts it as inside. */
  readonly failed: boolean;
}

export interface StoreCheckCtx {
  readonly fs: Fs;
  readonly clock: Clock;
  readonly env: PathEnv;
  /** The configured store directory; `undefined` means it is undetermined and the check denies. */
  readonly storeDir: string | undefined;
  /** `TTT_WORKSPACE_ROOT` when set. */
  readonly workspaceRoot?: string | undefined;
  /** The tool the hook is configured for (`--check-paths`), if any. */
  readonly declared?: ProtectedTool | 'any' | undefined;
  readonly toolName: string;
  readonly toolInput: unknown;
}

const GLOB_CHARS = /[*?[\]{}]/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const pathOps = (fs: Fs) => (fs.platform() === 'win32' ? win32 : posix);

function isMissing(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** `realpathNative` of the longest existing prefix with the missing segments appended. */
async function realOf(
  fs: Fs,
  abs: string,
): Promise<{ readonly real: string | undefined; readonly failed: boolean }> {
  const p = pathOps(fs);
  const tail: string[] = [];
  let current = abs;
  for (;;) {
    try {
      const real = await fs.realpathNative(current);
      return { real: tail.length === 0 ? real : p.join(real, ...tail.reverse()), failed: false };
    } catch (error) {
      if (!isMissing(error)) return { real: undefined, failed: true };
      const parent = p.dirname(current);
      if (parent === current) return { real: undefined, failed: false };
      tail.push(p.basename(current));
      current = parent;
    }
  }
}

function absoluteOf(fs: Fs, expanded: string, base?: string): string {
  const p = pathOps(fs);
  return base === undefined ? p.resolve(fs.cwd(), expanded) : p.resolve(fs.cwd(), base, expanded);
}

function uniq(list: readonly string[]): string[] {
  return [...new Set(list)];
}

/** The store's configured and real normalized forms. A missing store resolves its longest existing prefix. */
export async function loadStoreForms(fs: Fs, storeDir: string, env: PathEnv = {}): Promise<StoreForms> {
  const abs = absoluteOf(fs, expandHome(storeDir, fs.platform(), env));
  const forms = [normalizePathText(abs, fs.platform(), env)];
  const { real, failed } = await realOf(fs, abs);
  if (real !== undefined) forms.push(normalizePathText(real, fs.platform(), env));
  return { forms: uniq(forms), undetermined: failed };
}

/**
 * Textual and real normalized forms of `raw` for each base. An absolute `raw` ignores the bases.
 * An error that is not `ENOENT`/`ENOTDIR` sets `failed`.
 */
export async function resolveCandidate(
  fs: Fs,
  raw: string,
  bases: readonly string[],
  env: PathEnv = {},
): Promise<Candidate> {
  const platform = fs.platform();
  const p = pathOps(fs);
  const home = expandHome(raw, platform, env);
  const expanded = platform === 'win32' ? stripDevicePrefix(home) : home;
  const absolute = p.isAbsolute(expanded);
  const targets = absolute || bases.length === 0 ? [absoluteOf(fs, expanded)] : bases.map((b) => absoluteOf(fs, expanded, b));
  const forms: string[] = [];
  let failed = false;
  for (const target of uniq(targets)) {
    forms.push(normalizePathText(target, platform, env));
    const { real, failed: bad } = await realOf(fs, target);
    if (bad) failed = true;
    if (real !== undefined) forms.push(normalizePathText(real, platform, env));
  }
  return { forms: uniq(forms), failed };
}

const insideAny = (store: readonly string[], forms: readonly string[]): boolean =>
  forms.some((form) => store.some((s) => isUnder(s, form)));

async function globInside(
  fs: Fs,
  full: string,
  store: readonly string[],
  env: PathEnv,
): Promise<boolean> {
  const split = splitGlob(full);
  if (split === undefined) return true;
  const ignoreCase = fs.platform() === 'win32';
  for (const { prefix, rest } of split) {
    const literal = /^[a-z]:$/i.test(prefix) ? `${prefix}/` : prefix === '' ? '.' : prefix;
    const found = await resolveCandidate(fs, literal, [], env);
    if (found.failed) return true;
    if (found.forms.some((form) => store.some((s) => globReaches(form, rest, s, ignoreCase)))) return true;
  }
  return false;
}

async function candidateInside(
  fs: Fs,
  raw: string,
  bases: readonly string[],
  store: readonly string[],
  env: PathEnv,
): Promise<boolean> {
  const platform = fs.platform();
  // The `?` of a `\\?\` device prefix is not a glob character.
  const expanded = platform === 'win32' ? stripDevicePrefix(expandHome(raw, platform, env)) : expandHome(raw, platform, env);
  if (GLOB_CHARS.test(expanded)) {
    const fulls = pathOps(fs).isAbsolute(expanded)
      ? [expanded]
      : bases.map((b) => pathOps(fs).join(absoluteOf(fs, b), expanded));
    for (const full of uniq(fulls.length === 0 ? [absoluteOf(fs, expanded)] : fulls)) {
      if (await globInside(fs, full, store, env)) return true;
    }
    return false;
  }
  const found = await resolveCandidate(fs, raw, bases, env);
  return found.failed || insideAny(store, found.forms);
}

function bases(ctx: StoreCheckCtx, tool: ProtectedTool, strings: readonly string[]): string[] {
  const platform = ctx.fs.platform();
  const list: string[] = [];
  if (ctx.workspaceRoot !== undefined && ctx.workspaceRoot !== '') list.push(ctx.workspaceRoot);
  list.push(ctx.fs.cwd());
  if (tool === 'glob') {
    for (const s of strings) {
      const expanded = expandHome(s, platform, ctx.env);
      if (pathOps(ctx.fs).isAbsolute(expanded) && !GLOB_CHARS.test(expanded)) list.push(expanded);
    }
  }
  return uniq(list);
}

const deny = (reason: StoreDenyReason): StoreVerdict => ({ allow: false, reason });
const ALLOW: StoreVerdict = { allow: true };

/** Does this call reach the key store through a path argument of `fs_read`, `grep` or `glob`? */
export async function pathCheck(ctx: StoreCheckCtx): Promise<StoreVerdict> {
  if (!isRecord(ctx.toolInput)) return deny('invalid_input');
  const tool = identifyProtectedTool(ctx.declared, ctx.toolName);
  if (tool === undefined) return deny('unknown_tool');
  const skip = tool === 'grep' ? ['explanation', 'query'] : ['explanation'];
  const strings = uniq(stringsOf(ctx.toolInput, skip));
  if (tool === 'grep' && strings.length === 0) return ALLOW; // no Fs call (Req 12.3)
  if (ctx.storeDir === undefined) return deny('store_undetermined');
  const baseList = bases(ctx, tool, strings);
  const platform = ctx.fs.platform();
  const jobs: string[][] = strings.map((s) =>
    pathOps(ctx.fs).isAbsolute(expandHome(s, platform, ctx.env)) ? [s] : baseList.map(() => s),
  );
  if (jobs.reduce((n, j) => n + j.length, 0) > MAX_CANDIDATES) return deny('too_many_candidates');
  const { fs, env } = ctx;
  const storeDir = ctx.storeDir;
  const run = async (): Promise<StoreVerdict> => {
    try {
      const store = await loadStoreForms(fs, storeDir, env);
      if (store.undetermined) return deny('store_undetermined');
      const inside = await Promise.all(
        strings.map((s) => candidateInside(fs, s, baseList, store.forms, env).catch(() => true)),
      );
      return inside.some(Boolean) ? deny('reaches_store') : ALLOW;
    } catch {
      return deny('store_undetermined');
    }
  };
  const result = await within(ctx.clock, PATH_CHECK_BUDGET_MS, run);
  return result.done ? result.value : deny('timeout');
}

/** Does any text of the call (a shell command, for example) name the key store? */
export async function mentionCheck(ctx: StoreCheckCtx): Promise<StoreVerdict> {
  if (!isRecord(ctx.toolInput)) return deny('invalid_input');
  if (ctx.storeDir === undefined) return deny('store_undetermined');
  const { fs, env } = ctx;
  const storeDir = ctx.storeDir;
  const platform = fs.platform();
  const strings = stringsOf(ctx.toolInput);
  const run = async (): Promise<StoreVerdict> => {
    try {
      const store = await loadStoreForms(fs, storeDir, env);
      if (strings.some((text) => textNamesPath(text, store.forms, platform, env))) return deny('mentions_store');
      if (store.undetermined) return deny('store_undetermined');
      const tokens = uniq(strings.flatMap((text) => extractPathTokens(text)));
      if (tokens.length > MAX_MENTION_TOKENS) return deny('too_many_candidates');
      const found = await Promise.all(tokens.map((t) => resolveCandidate(fs, t, [fs.cwd()], env).catch(() => undefined)));
      const hit = found.some((c) => c === undefined || c.failed || insideAny(store.forms, c.forms));
      return hit ? deny('mentions_store') : ALLOW;
    } catch {
      return deny('store_undetermined');
    }
  };
  const result = await within(ctx.clock, PATH_CHECK_BUDGET_MS, run);
  return result.done ? result.value : deny('timeout');
}
