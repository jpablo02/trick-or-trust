// Shared Dpapi resolution for every Agent_CLI command that reads the agent key (H33).
import type { Dpapi, Fs, Process, ProcessRunner } from '../deps.js';
import { createDpapi } from '../dpapi.js';

export interface DpapiWiringDeps {
  readonly fs: Fs;
  readonly proc?: Process | undefined;
  readonly runner?: ProcessRunner | undefined;
}

/** The override (test seam) wins. Otherwise a real Dpapi on Windows when a runner exists, else undefined. */
export function resolveAgentDpapi(deps: DpapiWiringDeps, override?: Dpapi): Dpapi | undefined {
  if (override !== undefined) return override;
  if (deps.fs.platform() !== 'win32' || deps.runner === undefined) return undefined;
  return createDpapi(deps.runner, deps.proc?.env('SystemRoot'));
}
