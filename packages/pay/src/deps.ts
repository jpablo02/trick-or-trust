// Injectable interfaces of the pay package (agent-payments design, "3. Pay package").
// Decision logic is pure; all I/O goes through these. Production wiring lives in `adapters.ts` and `bin/`.
import type { Fs, GuardDeps } from '@trick-or-trust/guard';

/**
 * The Guard's `Fs` plus the two operations the spend ledger lock needs.
 * Everything else (atomic write, read with a size bound, stat, mkdirp) comes from `Fs`.
 */
export interface PayFs extends Fs {
  /**
   * Creates the file only if it does not exist (flag `wx`) and writes `data`. Resolves `'exists'` when the
   * file is already there. Rejects on any other error. The two outcomes are decided atomically by the OS.
   */
  createExclusive(path: string, data: string, mode: number): Promise<'created' | 'exists'>;
  /** Removes the file. A file that is already gone is not an error. */
  remove(path: string): Promise<void>;
}

/** The Guard dependencies with the pay file system. The Relay settings travel in `PayConfig`. */
export type PayDeps = Omit<GuardDeps, 'fs'> & { readonly fs: PayFs };
