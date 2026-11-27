// Shared pieces of the `ttt-pay` commands: where output goes, and the production wiring of the file system and DPAPI.
import { randomBytes } from 'node:crypto';
import {
  createClock,
  createDpapi,
  createNetwork,
  createProcess,
  createProcessRunner,
  createStdin,
  type Clock,
  type Dpapi,
  type Fs,
  type Network,
  type Process,
  type ProcessRunner,
  type Stdin,
} from '@trick-or-trust/guard';
import { createPayFs } from '../adapters.js';
import type { PayFs } from '../deps.js';
import type { CliIo } from './dispatch.js';

/** Text output of a command: standard output for results, standard error for failures. */
export interface Out {
  write(text: string): void;
  writeError(text: string): void;
}

export const outOf = (io: CliIo): Out => ({ write: (text) => io.stdout(text), writeError: (text) => io.stderr(text) });

/** What the commands need from the machine. Tests fill it with fakes. */
export interface CommandDeps {
  readonly fs: PayFs;
  readonly proc: Pick<Process, 'env'>;
  readonly out: Out;
  readonly clock: Clock;
  readonly net: Network;
  readonly stdin: Stdin;
  readonly random: (bytes: number) => Uint8Array;
  readonly runner?: ProcessRunner | undefined;
  /** Test seam. Defaults to the Windows DPAPI built from `runner`. */
  readonly dpapi?: Dpapi | undefined;
}

export function productionDeps(io: CliIo): CommandDeps {
  return {
    fs: createPayFs(),
    proc: createProcess(),
    out: outOf(io),
    clock: createClock(),
    net: createNetwork(),
    stdin: createStdin(),
    random: (bytes) => new Uint8Array(randomBytes(bytes)),
    runner: createProcessRunner(),
  };
}

/** The test seam wins. Otherwise a real DPAPI on Windows when a runner exists. */
export function dpapiOf(deps: Pick<CommandDeps, 'fs' | 'proc' | 'runner' | 'dpapi'>): Dpapi | undefined {
  if (deps.dpapi !== undefined) return deps.dpapi;
  if ((deps.fs as Fs).platform() !== 'win32' || deps.runner === undefined) return undefined;
  return createDpapi(deps.runner, deps.proc.env('SystemRoot'));
}
