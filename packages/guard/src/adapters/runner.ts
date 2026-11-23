// Real ProcessRunner over node:child_process execFile. Edge code: no shell, argument array only.
import { execFile } from 'node:child_process';
import type { ProcessRunner, RunResult } from '../deps.js';

/** Largest stdout the runner will return. */
export const MAX_STDOUT_BYTES = 64 * 1024;

const FAILED: RunResult = { code: null, stdout: '', timedOut: false };

export function createProcessRunner(): ProcessRunner {
  return {
    run(file, args, opts) {
      return new Promise<RunResult>((resolve) => {
        try {
          const child = execFile(
            file,
            [...args],
            {
              shell: false,
              windowsHide: true,
              encoding: 'utf8',
              timeout: opts.timeoutMs,
              killSignal: 'SIGKILL',
              maxBuffer: MAX_STDOUT_BYTES,
            },
            (error, stdout) => {
              const out = typeof stdout === 'string' ? stdout.slice(0, MAX_STDOUT_BYTES) : '';
              if (error === null) {
                resolve({ code: 0, stdout: out, timedOut: false });
                return;
              }
              const e = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null };
              if (typeof e.code === 'number') {
                resolve({ code: e.code, stdout: out, timedOut: false });
                return;
              }
              // Spawn failure, output over the cap (child killed), or timeout (killed by signal).
              const overCap = e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
              const timedOut = !overCap && e.killed === true && typeof e.signal === 'string';
              resolve({ code: null, stdout: out, timedOut });
            },
          );
          // A child that exits before reading stdin raises EPIPE here; the exit callback still reports.
          child.stdin?.on('error', () => undefined);
          child.stdin?.end(opts.input ?? '');
        } catch {
          resolve(FAILED);
        }
      });
    },
  };
}
