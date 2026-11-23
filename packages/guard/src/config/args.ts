import type { ConfigResult } from './types.js';

/** Tools whose path arguments the Guard can check against the key store. */
export type ProtectedTool = 'fs_read' | 'grep' | 'glob';

const PROTECTED_TOOLS: readonly string[] = ['fs_read', 'grep', 'glob'];

export interface GuardArgs {
  readonly assumeSensitive: boolean;
  readonly policyPath?: string;
  /** Path-check mode: a specific tool, or `any` to infer the tool from the hook input. */
  readonly checkPaths?: ProtectedTool | 'any';
}

const INVALID = { ok: false, error: { code: 'args_invalid' } } as const;

/**
 * Parses the Guard command line. Any unknown argument, `--policy` without a value, an unknown
 * `--check-paths` tool, or `--check-paths` combined with `--assume-sensitive` or `--policy` is `args_invalid`.
 */
export function parseGuardArgs(argv: readonly string[]): ConfigResult<GuardArgs> {
  let assumeSensitive = false;
  let policyPath: string | undefined;
  let checkPaths: ProtectedTool | 'any' | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--assume-sensitive') {
      assumeSensitive = true;
    } else if (arg === '--policy') {
      const next = argv[i + 1];
      if (next === undefined || next === '' || next.startsWith('--')) return INVALID;
      policyPath = next;
      i += 1;
    } else if (arg === '--check-paths') {
      checkPaths = 'any';
    } else if (arg !== undefined && arg.startsWith('--check-paths=')) {
      const tool = arg.slice('--check-paths='.length);
      if (!PROTECTED_TOOLS.includes(tool)) return INVALID;
      checkPaths = tool as ProtectedTool;
    } else {
      return INVALID;
    }
  }
  if (checkPaths !== undefined && (assumeSensitive || policyPath !== undefined)) return INVALID;
  const value: GuardArgs = {
    assumeSensitive,
    ...(policyPath === undefined ? {} : { policyPath }),
    ...(checkPaths === undefined ? {} : { checkPaths }),
  };
  return { ok: true, value };
}
