/**
 * Pure validator for the Guard hooks in the Crew hooks file (Requirement 9.1 to 9.10).
 * It reads the parsed JSON, This_Checkout and the platform. It does no I/O: the existence
 * of each `guard.js` is checked by the Check through `FsPort.exists`.
 */
import {
  ASSUME_SENSITIVE_FLAG,
  CHECK_PATHS_FLAG,
  CREW_COMMAND_REGEX,
  CREW_MATCHERS,
  FORMATS,
  PROTECTED_TOOLS,
} from '@trick-or-trust/guard/hooks-check';
import { safeName } from './safe.js';

export interface HookFindings {
  /** The JSON is an object with a `hooks` array. */
  readonly fileValid: boolean;
  /** Canonical matchers with no hook. */
  readonly missing: readonly string[];
  /** Canonical matchers with more than one hook. */
  readonly duplicated: readonly string[];
  /** `safeName()`d matchers of Guard-targeting hooks outside the canonical set. */
  readonly extra: readonly string[];
  /** Canonical matchers with a hook whose `enabled` is not true. */
  readonly disabled: readonly string[];
  /** Canonical matchers with a hook whose command has a wrong shape or flag. */
  readonly badFlags: readonly string[];
  /** Canonical matchers with a hook whose `guard.js` is not this checkout's. */
  readonly foreignPaths: readonly string[];
  /** Quoted `guard.js` path of every canonical hook, for the existence check. Never printed. */
  readonly guardPaths: readonly { readonly matcher: string; readonly path: string }[];
}

const GUARD_TARGET = /ttt-guard|guard\.js/;
const QUOTED_PATH = /^node "([^"]*)" /;
const GUARD_BIN_SUFFIX = 'packages/guard/dist/bin/guard.js';

const EMPTY: HookFindings = {
  fileValid: false,
  missing: [],
  duplicated: [],
  extra: [],
  disabled: [],
  badFlags: [],
  foreignPaths: [],
  guardPaths: [],
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Normalizes separators and the trailing slash; lowercases on win32 (case-insensitive drives and paths). */
export function normalizeGuardPath(p: string, platform: NodeJS.Platform): string {
  const n = p.replace(/\\/g, '/').replace(/\/+$/, '');
  return platform === 'win32' ? n.toLowerCase() : n;
}

function expectedFlag(matcher: string): string {
  return PROTECTED_TOOLS.includes(matcher) ? `${CHECK_PATHS_FLAG}=${matcher}` : ASSUME_SENSITIVE_FLAG;
}

function unique<T>(list: readonly T[]): T[] {
  return [...new Set(list)];
}

export function validateGuardHooks(
  json: unknown,
  input: { readonly checkout: string; readonly platform: NodeJS.Platform },
): HookFindings {
  if (!isRecord(json)) return EMPTY;
  const hooks = FORMATS.crew.hooks(json);
  if (hooks === undefined) return EMPTY;

  const expectedPath = normalizeGuardPath(`${input.checkout.replace(/[\\/]+$/, '')}/${GUARD_BIN_SUFFIX}`, input.platform);
  const counts = new Map<string, number>();
  const extra: string[] = [];
  const disabled: string[] = [];
  const badFlags: string[] = [];
  const foreignPaths: string[] = [];
  const guardPaths: { matcher: string; path: string }[] = [];

  for (const hook of hooks) {
    if (!isRecord(hook)) continue;
    const matcher = hook['matcher'];
    const command = hook['command'];
    const commandText = typeof command === 'string' ? command : '';

    if (typeof matcher !== 'string' || !CREW_MATCHERS.includes(matcher)) {
      if (GUARD_TARGET.test(commandText)) {
        extra.push(typeof matcher === 'string' ? safeName(matcher) : safeName(''));
      }
      continue;
    }

    counts.set(matcher, (counts.get(matcher) ?? 0) + 1);
    if (hook['enabled'] !== true) disabled.push(matcher);

    const flagOk =
      CREW_COMMAND_REGEX.test(commandText) && commandText.endsWith(` ${expectedFlag(matcher)}`);
    if (!flagOk) badFlags.push(matcher);

    const m = QUOTED_PATH.exec(commandText);
    const quoted = m?.[1];
    if (quoted !== undefined) {
      guardPaths.push({ matcher, path: quoted });
      if (normalizeGuardPath(quoted, input.platform) !== expectedPath) foreignPaths.push(matcher);
    }
  }

  return {
    fileValid: true,
    missing: CREW_MATCHERS.filter((m) => (counts.get(m) ?? 0) === 0),
    duplicated: CREW_MATCHERS.filter((m) => (counts.get(m) ?? 0) > 1),
    extra: unique(extra),
    disabled: unique(disabled),
    badFlags: unique(badFlags),
    foreignPaths: unique(foreignPaths),
    guardPaths,
  };
}
