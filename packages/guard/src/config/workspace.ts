import { isAbsolutePath, type Platform } from './paths.js';
import type { ConfigResult } from './types.js';

export interface WorkspaceRootInput {
  /** Value of `TTT_WORKSPACE_ROOT` after merging, if any. */
  value: string | undefined;
  cwd: string;
  isDirectory: (path: string) => Promise<boolean>;
  platform: Platform;
}

/** Req 13.13, 13.14: an absolute existing directory, else the working directory when unset. */
export async function resolveWorkspaceRoot(input: WorkspaceRootInput): Promise<ConfigResult<string>> {
  const invalid: ConfigResult<string> = { ok: false, error: { code: 'workspace_invalid' } };
  if (input.value === undefined) return { ok: true, value: input.cwd };
  if (!isAbsolutePath(input.value, input.platform)) return invalid;
  try {
    if (!(await input.isDirectory(input.value))) return invalid;
  } catch {
    return invalid;
  }
  return { ok: true, value: input.value };
}
