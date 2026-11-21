import type { Fs } from '../deps.js';
import { posix, win32 } from '../path-ops.js';
import type { Policy } from '../policy/index.js';
import { extractTargets, toolKind, type ResolvedPath, type Resolved } from './classify.js';
import type { HookInput } from './hook-input.js';

/** Where the workspace root comes from. `unresolved` marks a configuration failure (Req 9.10). */
export type WorkspaceSource =
  | { kind: 'configured'; path: string }
  | { kind: 'cwd' }
  | { kind: 'unresolved' };

type PathFs = Pick<Fs, 'realpath' | 'cwd' | 'platform'>;

/**
 * Canonicalizes `path` with `Fs.realpath`. When the path does not exist, the nearest
 * existing ancestor is canonicalized and the remaining segments are appended and normalized.
 */
export async function canonicalize(fs: PathFs, path: string): Promise<ResolvedPath> {
  const mod = fs.platform() === 'win32' ? win32 : posix;
  if (path.length === 0 || path.includes('\0') || !mod.isAbsolute(path)) return undefined;
  const rest: string[] = [];
  let current = path;
  for (;;) {
    try {
      const real = await fs.realpath(current);
      return mod.normalize(mod.join(real, ...rest.reverse()));
    } catch {
      const parent = mod.dirname(current);
      if (parent === current) return undefined;
      rest.push(mod.basename(current));
      current = parent;
    }
  }
}

async function resolveWorkspace(fs: PathFs, source: WorkspaceSource): Promise<ResolvedPath> {
  if (source.kind === 'unresolved') return undefined;
  const raw = source.kind === 'cwd' ? fs.cwd() : source.path;
  return canonicalize(fs, raw);
}

async function resolveOne(
  fs: PathFs,
  raw: string,
  workspace: ResolvedPath,
): Promise<ResolvedPath> {
  const mod = fs.platform() === 'win32' ? win32 : posix;
  if (mod.isAbsolute(raw)) return canonicalize(fs, raw);
  if (workspace === undefined || raw.length === 0) return undefined;
  return canonicalize(fs, `${workspace}${mod.sep}${raw}`);
}

/**
 * Edge step before `classify`. Canonicalizes every path target of the call and the
 * workspace root. The root is resolved only for tools that need it (file writes and shell
 * commands); a read-only or unlisted tool never touches the file system (Req 9.9, 9.10).
 */
export async function resolvePaths(
  fs: PathFs,
  hook: HookInput,
  policy: Policy,
  source: WorkspaceSource,
): Promise<Resolved> {
  const platform = fs.platform();
  const kind = toolKind(hook.toolName, policy);
  const paths = new Map<string, ResolvedPath>();
  if (kind !== 'file_write' && kind !== 'shell') return { platform, workspace: undefined, paths };
  const workspace = await resolveWorkspace(fs, source);
  const targets = extractTargets(hook, policy, platform);
  for (const raw of [...targets.paths, ...targets.commandPathArgs]) {
    if (!paths.has(raw)) paths.set(raw, await resolveOne(fs, raw, workspace));
  }
  return { platform, workspace, paths };
}
