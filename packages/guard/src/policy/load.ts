import { DEFAULT_POLICY } from './default.js';
import { parsePolicy } from './parse.js';
import { MAX_POLICY_BYTES, type Policy, type PolicyResult } from './types.js';

/**
 * Minimal structural subset of the `Fs` interface in `src/deps.ts` (design.md).
 * Any full `Fs` satisfies it.
 */
export interface PolicyFs {
  readFile(path: string, maxBytes: number): Promise<string>;
  exists(path: string): Promise<boolean>;
  stat(path: string): Promise<{ size: number; mtimeMs: number; mode: number } | undefined>;
}

export interface LoadPolicyOptions {
  /** Value of `--policy`, if given. */
  policyArg?: string | undefined;
  /** Reads a process environment variable. */
  env: (name: string) => string | undefined;
  fs: PolicyFs;
}

export const POLICY_ENV_VAR = 'TTT_GUARD_POLICY';

const unreadable = { ok: false, error: { code: 'policy_invalid', category: 'unreadable', message: 'policy file cannot be read' } } as const;
const tooLarge = { ok: false, error: { code: 'policy_invalid', category: 'too_large', message: 'policy file is larger than 1 MB' } } as const;

function pickPath(opts: LoadPolicyOptions): string | undefined {
  if (opts.policyArg !== undefined && opts.policyArg !== '') return opts.policyArg;
  const fromEnv = opts.env(POLICY_ENV_VAR);
  return fromEnv !== undefined && fromEnv !== '' ? fromEnv : undefined;
}

/** Loads the Policy. `--policy` beats the environment; no path or a missing file gives the default. */
export async function loadPolicy(opts: LoadPolicyOptions): Promise<PolicyResult<Policy>> {
  const path = pickPath(opts);
  if (path === undefined) return { ok: true, value: DEFAULT_POLICY };
  try {
    if (!(await opts.fs.exists(path))) return { ok: true, value: DEFAULT_POLICY };
    const info = await opts.fs.stat(path);
    if (info !== undefined && info.size > MAX_POLICY_BYTES) return tooLarge;
    const text = await opts.fs.readFile(path, MAX_POLICY_BYTES + 1);
    if (Buffer.byteLength(text, 'utf8') > MAX_POLICY_BYTES) return tooLarge;
    return parsePolicy(text);
  } catch {
    return unreadable;
  }
}
