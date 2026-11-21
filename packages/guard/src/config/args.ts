import type { ConfigResult } from './types.js';

export interface GuardArgs {
  readonly assumeSensitive: boolean;
  readonly policyPath?: string;
}

/** Parses the Guard command line. Any unknown argument, or `--policy` without a value, is `args_invalid`. */
export function parseGuardArgs(argv: readonly string[]): ConfigResult<GuardArgs> {
  let assumeSensitive = false;
  let policyPath: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--assume-sensitive') {
      assumeSensitive = true;
    } else if (arg === '--policy') {
      const next = argv[i + 1];
      if (next === undefined || next === '' || next.startsWith('--')) {
        return { ok: false, error: { code: 'args_invalid' } };
      }
      policyPath = next;
      i += 1;
    } else {
      return { ok: false, error: { code: 'args_invalid' } };
    }
  }
  return { ok: true, value: policyPath === undefined ? { assumeSensitive } : { assumeSensitive, policyPath } };
}
