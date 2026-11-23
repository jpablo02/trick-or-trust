/**
 * Pure ACL logic for the Agent_Key_Store (Windows `icacls`). No I/O, no clock.
 * The edge (`acl.ts`) runs the processes and feeds their text into these functions.
 */

export type Ace = { readonly principal: string; readonly flags: ReadonlySet<string> };

export type AclVerdict =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason:
        | 'extra_principal'
        | 'missing_principal'
        | 'not_full'
        | 'inherited_on_dir'
        | 'deny_entry';
    };

export type ProtectionLevel = 'strong' | 'weak' | 'mode-only';

export const SYSTEM_SID = 'S-1-5-18';

const SID_PATTERN = /^S-1-\d+(-\d+)+$/;
const WHOAMI_LINE = /^"[^"]*","([^"]*)"$/;
const ACE_LINE = /^(.+?):((?:\([^()]*\))+)$/;

/** Reads the SID from `whoami /user /fo csv /nh` output. Anything else returns undefined. */
export function parseWhoami(text: string): { sid: string } | undefined {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
  if (lines.length !== 1) return undefined;
  const sid = WHOAMI_LINE.exec(lines[0] ?? '')?.[1];
  return sid !== undefined && SID_PATTERN.test(sid) ? { sid } : undefined;
}

/**
 * Argument arrays for `icacls`, to run in order. The path is always the first element and is
 * never joined with other text. Principals are addressed by SID only.
 */
export function buildAclCalls(
  path: string,
  kind: 'dir' | 'file',
  userSid: string,
): readonly (readonly string[])[] {
  const rights = kind === 'dir' ? '(OI)(CI)F' : 'F';
  return [
    [path, '/reset'],
    [path, '/inheritance:r'],
    [path, '/grant:r', `*${userSid}:${rights}`, '/grant:r', `*${SYSTEM_SID}:${rights}`],
  ];
}

function stripPathPrefix(line: string, path: string): string {
  const trimmed = line.trim();
  return path !== '' && trimmed.toLowerCase().startsWith(path.toLowerCase())
    ? trimmed.slice(path.length).trim()
    : trimmed;
}

function parseAceLine(line: string): Ace | undefined {
  const match = ACE_LINE.exec(line);
  if (match === null) return undefined;
  const flags = new Set<string>();
  for (const group of (match[2] ?? '').match(/\(([^()]*)\)/g) ?? []) {
    for (const part of group.slice(1, -1).split(',')) flags.add(part.trim().toUpperCase());
  }
  return { principal: (match[1] ?? '').trim(), flags };
}

/** Parses the entries of `icacls <path>` output. Lines that are not entries are skipped. */
export function parseIcaclsAces(text: string, path: string): Ace[] {
  const aces: Ace[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === '') break;
    const ace = parseAceLine(stripPathPrefix(raw, path));
    if (ace !== undefined) aces.push(ace);
  }
  return aces;
}

/** Keeps ASCII characters only and lowercases: icacls prints in the OEM code page. */
function reduceName(name: string): string {
  let out = '';
  for (const ch of name) if (ch.charCodeAt(0) < 128) out += ch;
  return out.trim().toLowerCase();
}

type Names = { readonly user: string; readonly system: string };

function isPermitted(ace: Ace, names: Names): boolean {
  const p = reduceName(ace.principal);
  return p === names.user || p === names.system;
}

function firstFailure(aces: readonly Ace[], names: Names): AclVerdict {
  if (aces.some((a) => a.flags.has('DENY'))) return { ok: false, reason: 'deny_entry' };
  if (aces.some((a) => !isPermitted(a, names))) return { ok: false, reason: 'extra_principal' };
  if (aces.some((a) => !a.flags.has('F'))) return { ok: false, reason: 'not_full' };
  return { ok: true };
}

function holds(aces: readonly Ace[], name: string): boolean {
  return aces.some((a) => reduceName(a.principal) === name);
}

/**
 * Accepts only when the directory and every file list nothing but the current user and SYSTEM,
 * all as allow entries with Full control, both principals appear on the directory, and the
 * directory has no inherited entry. Files may carry inherited entries for those two only.
 */
export function verifyAcl(input: {
  readonly dir: readonly Ace[];
  readonly files: readonly (readonly Ace[])[];
  readonly userName: string;
  readonly systemName: string;
}): AclVerdict {
  const names: Names = { user: reduceName(input.userName), system: reduceName(input.systemName) };
  if (input.dir.some((a) => a.flags.has('I'))) return { ok: false, reason: 'inherited_on_dir' };
  for (const aces of [input.dir, ...input.files]) {
    const verdict = firstFailure(aces, names);
    if (!verdict.ok) return verdict;
  }
  if (!holds(input.dir, names.user) || !holds(input.dir, names.system)) {
    return { ok: false, reason: 'missing_principal' };
  }
  return { ok: true };
}

/** `strong` only on Windows with a verified ACL, a V2 key file and a store outside workspaces. */
export function protectionLevel(i: {
  readonly platform: string;
  readonly aclVerified: boolean;
  readonly keyVersion: 1 | 2;
  readonly inWorkspace: boolean;
}): ProtectionLevel {
  if (i.platform !== 'win32') return 'mode-only';
  return i.aclVerified && i.keyVersion === 2 && !i.inWorkspace ? 'strong' : 'weak';
}

function normalizeForCompare(text: string, windows: boolean): string {
  const unified = windows ? text.replace(/\\/g, '/').toLowerCase() : text;
  return unified.replace(/\/+/g, '/').replace(/\/$/, '');
}

/** True when `store` equals or lies under any non-empty root. Inputs are already resolved paths. */
export function storeInWorkspace(store: string, roots: readonly string[], platform: string): boolean {
  if (store.trim() === '') return false;
  const windows = platform === 'win32';
  const s = normalizeForCompare(store.trim(), windows);
  return roots
    .filter((r) => r.trim() !== '')
    .map((r) => normalizeForCompare(r.trim(), windows))
    .some((r) => s === r || s.startsWith(`${r}/`));
}
