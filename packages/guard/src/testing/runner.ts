// Test support only. Recording fake `ProcessRunner`: no process is ever spawned.
import type { ProcessRunner, RunResult } from '../deps.js';

export interface RunnerCall {
  readonly file: string;
  readonly args: readonly string[];
  readonly input: string | undefined;
  readonly timeoutMs: number;
}

export type RunnerHandler = (call: RunnerCall) => RunResult | Promise<RunResult>;

export interface FakeRunner extends ProcessRunner {
  readonly calls: readonly RunnerCall[];
  /** Replaces the handler for later calls. */
  respond(handler: RunnerHandler): void;
}

const OK: RunResult = { code: 0, stdout: '', timedOut: false };

/** Default handler answers every call with exit code 0 and empty output. */
export function createFakeRunner(handler: RunnerHandler = () => OK): FakeRunner {
  const calls: RunnerCall[] = [];
  let current = handler;
  return {
    calls,
    respond(next) {
      current = next;
    },
    async run(file, args, opts) {
      const call: RunnerCall = { file, args: [...args], input: opts.input, timeoutMs: opts.timeoutMs };
      calls.push(call);
      try {
        return await current(call);
      } catch {
        return { code: null, stdout: '', timedOut: false }; // the real runner never rejects
      }
    },
  };
}
