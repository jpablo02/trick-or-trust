import type { Policy } from '../policy/index.js';
import type { HookInput } from './hook-input.js';

export type Platform = 'posix' | 'win32';
export type Sensitivity = 'sensitive' | 'not_sensitive';

/** Which default rule applies to a tool name (rules 1 to 5, in this order). */
export type ToolKind = 'read_only' | 'sensitive' | 'file_write' | 'shell' | 'other';

/** A path after canonicalization. `undefined` means it could not be resolved (Req 9.10). */
export type ResolvedPath = string | undefined;

/**
 * Edge output consumed by the pure `classify`.
 * `workspace` is the canonical workspace root, or `undefined` when it is not needed or unresolved.
 * `paths` maps each raw target string from `extractTargets` to its canonical path.
 */
export interface Resolved {
  platform: Platform;
  workspace: ResolvedPath;
  paths: ReadonlyMap<string, ResolvedPath>;
}

export interface Targets {
  /** Raw strings found in the Policy `pathFields` (file write tools only). */
  paths: string[];
  /** Raw command strings found in the Policy `commandFields` (shell tools only). */
  commands: string[];
  /** Absolute path arguments of simple shell commands, to be resolved by the edge. */
  commandPathArgs: string[];
  /** True when a target field has the wrong type or no target was found at all. */
  malformed: boolean;
}

export function toolKind(toolName: string, policy: Policy): ToolKind {
  if (policy.readOnlyTools.includes(toolName)) return 'read_only';
  if (policy.sensitiveTools.includes(toolName)) return 'sensitive';
  if (policy.fileWriteTools.includes(toolName)) return 'file_write';
  if (policy.shellTools.includes(toolName)) return 'shell';
  return 'other';
}

/** Characters that make a shell command more than one simple command, or hide its arguments. */
const SHELL_META = /[;|&<>$`(){}[\]!#~'"%^\n\r\0]/;
const ABSOLUTE_ARG = /^([\\/]|[A-Za-z]:)/;

/** Splits a simple command into tokens. `undefined` when it is not a simple command. */
export function parseSimpleCommand(command: string, platform: Platform): string[] | undefined {
  if (SHELL_META.test(command)) return undefined;
  if (platform === 'posix' && command.includes('\\')) return undefined;
  const tokens = command.trim().split(/\s+/).filter((t) => t.length > 0);
  return tokens.length === 0 ? undefined : tokens;
}

/** The value a token may point to as a path: the token, or the value of `--opt=value`. */
function pathValue(token: string): string {
  if (!token.startsWith('-')) return token;
  const eq = token.indexOf('=');
  return eq === -1 ? '' : token.slice(eq + 1);
}

const isAbsoluteArg = (token: string): boolean => ABSOLUTE_ARG.test(pathValue(token));
const hasDotDot = (token: string): boolean => pathValue(token).split(/[\\/]/).includes('..');

function collectStrings(
  input: Record<string, unknown>,
  fields: readonly string[],
  out: string[],
  allowArray: boolean,
): boolean {
  let malformed = false;
  for (const field of fields) {
    if (!Object.hasOwn(input, field)) continue;
    const value = input[field];
    if (typeof value === 'string') out.push(value);
    else if (allowArray && Array.isArray(value) && value.every((v) => typeof v === 'string')) {
      out.push(...(value as string[]));
    } else malformed = true;
  }
  return malformed;
}

/**
 * Pulls path and command strings from `tool_input` using the Policy field names.
 * Pure. Only the targets of the rule that applies to the tool are returned.
 */
export function extractTargets(
  hook: HookInput,
  policy: Policy,
  platform: Platform = 'posix',
): Targets {
  const kind = toolKind(hook.toolName, policy);
  const targets: Targets = { paths: [], commands: [], commandPathArgs: [], malformed: false };
  if (kind === 'file_write') {
    targets.malformed = collectStrings(hook.toolInput, policy.pathFields, targets.paths, true);
    if (targets.paths.length === 0) targets.malformed = true;
  } else if (kind === 'shell') {
    targets.malformed = collectStrings(hook.toolInput, policy.commandFields, targets.commands, false);
    if (targets.commands.length === 0) targets.malformed = true;
    for (const command of targets.commands) {
      const tokens = parseSimpleCommand(command, platform);
      if (tokens === undefined) continue;
      for (const token of tokens.slice(1)) {
        if (isAbsoluteArg(token)) targets.commandPathArgs.push(pathValue(token));
      }
    }
  }
  return targets;
}

function toCompare(path: string, platform: Platform): string | undefined {
  let p = path;
  if (platform === 'win32') {
    p = p.replaceAll('\\', '/').toLowerCase();
    if (p.startsWith('//?/')) p = p.slice(4);
    const unc = p.startsWith('//');
    p = (unc ? '/' : '') + p.replace(/\/{2,}/g, '/');
    if (!/^[a-z]:\//.test(p + '/') && !unc) return undefined;
  } else if (!p.startsWith('/')) {
    return undefined;
  } else {
    p = p.replace(/\/{2,}/g, '/');
  }
  if (p.split('/').some((s) => s === '.' || s === '..')) return undefined;
  return p.endsWith('/') ? p : p + '/';
}

/**
 * Canonical containment check: true when `path` is `root` or below it.
 * Both arguments must be absolute canonical paths; anything else is not inside.
 * On win32 the drive letter and the whole path compare case-insensitively and
 * `\` equals `/`.
 */
export function isInside(root: string, path: string, platform: Platform): boolean {
  const r = toCompare(root, platform);
  const p = toCompare(path, platform);
  if (r === undefined || p === undefined) return false;
  return p.startsWith(r);
}

function pathInside(raw: string, resolved: Resolved): boolean {
  const canonical = resolved.paths.get(raw);
  if (canonical === undefined || resolved.workspace === undefined) return false;
  return isInside(resolved.workspace, canonical, resolved.platform);
}

function classifyFileWrite(hook: HookInput, policy: Policy, resolved: Resolved): Sensitivity {
  const targets = extractTargets(hook, policy, resolved.platform);
  if (targets.malformed) return 'sensitive';
  return targets.paths.every((p) => pathInside(p, resolved)) ? 'not_sensitive' : 'sensitive';
}

function isSafeCommand(command: string, policy: Policy, resolved: Resolved): boolean {
  const tokens = parseSimpleCommand(command, resolved.platform);
  if (tokens === undefined) return false;
  const head = tokens[0] ?? '';
  const two = tokens.length > 1 ? `${head} ${tokens[1] ?? ''}` : undefined;
  const listed =
    policy.safeShellCommands.includes(head) ||
    (two !== undefined && policy.safeShellCommands.includes(two));
  if (!listed) return false;
  for (const token of tokens.slice(1)) {
    if (hasDotDot(token)) return false;
    if (isAbsoluteArg(token) && !pathInside(pathValue(token), resolved)) return false;
  }
  return true;
}

function classifyShell(hook: HookInput, policy: Policy, resolved: Resolved): Sensitivity {
  const targets = extractTargets(hook, policy, resolved.platform);
  if (targets.malformed) return 'sensitive';
  return targets.commands.every((c) => isSafeCommand(c, policy, resolved))
    ? 'not_sensitive'
    : 'sensitive';
}

/**
 * The five default rules (Req 9.4 to 9.6, 9.9, 9.10). Pure function of its three arguments (Req 9.7).
 * Whenever the answer cannot be established the result is `sensitive`.
 */
export function classify(hook: HookInput, policy: Policy, resolved: Resolved): Sensitivity {
  switch (toolKind(hook.toolName, policy)) {
    case 'read_only':
      return 'not_sensitive';
    case 'sensitive':
      return 'sensitive';
    case 'file_write':
      return classifyFileWrite(hook, policy, resolved);
    case 'shell':
      return classifyShell(hook, policy, resolved);
    case 'other':
      return 'sensitive';
  }
}
