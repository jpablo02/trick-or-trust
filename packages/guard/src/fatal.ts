// Fatal handlers (Requirements 11.7, 11.11, 11.12).
// An uncaught exception or unhandled rejection denies with a fixed reason and exits 2.
// The error value is never read, printed or inspected, so secrets, non-Error values and
// hostile objects (throwing getters or toString) cannot reach stderr or change the exit code.
import { denyReason } from './core/deny.js';
import type { Process } from './deps.js';

const installed = new WeakSet<Process>();

/** Registers the fatal handler on `proc` once. Later calls on the same Process do nothing. */
export function installFatalHandlers(proc: Process): void {
  if (installed.has(proc)) return;
  installed.add(proc);
  proc.onFatal(() => {
    try {
      proc.stderr(denyReason('internal_error') + '\n');
    } finally {
      proc.exit(2);
    }
  });
}
