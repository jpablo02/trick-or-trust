// Test support only. Fake `Stdin`, `Tty` and `Process` that record what the code under test does.
import type { Clock, Process, Stdin, Tty } from '../deps.js';

const encoder = new TextEncoder();
const never = (): Promise<never> => new Promise<never>(() => {});

export interface FakeStdinOptions {
  /** Pause on the clock before each chunk. */
  delayMs?: number;
  clock?: Clock;
  /** After the chunks, never end (simulates a silent pipe). */
  hang?: boolean;
  /** After the chunks, throw this instead of ending. */
  error?: unknown;
}

export interface FakeStdin extends Stdin {
  /** Chunks handed out so far. */
  readonly delivered: () => number;
}

export function createFakeStdin(
  chunks: readonly (string | Uint8Array)[],
  options: FakeStdinOptions = {},
): FakeStdin {
  let delivered = 0;
  return {
    delivered: () => delivered,
    chunks() {
      return (async function* (): AsyncGenerator<Uint8Array> {
        for (const c of chunks) {
          if (options.delayMs !== undefined && options.clock !== undefined) {
            await options.clock.sleep(options.delayMs);
          }
          delivered += 1;
          yield typeof c === 'string' ? encoder.encode(c) : c;
        }
        if (options.error !== undefined) throw options.error;
        if (options.hang === true) await never();
      })();
    },
  };
}

export interface FakeTtyOptions {
  interactive?: boolean;
  /** Lines returned by `readLine` in order. `undefined` is EOF. When exhausted, `readLine` waits for abort. */
  lines?: readonly (string | undefined)[];
}

export interface FakeTty extends Tty {
  readonly prompts: string[];
  readonly written: string[];
  readonly errors: string[];
}

export function createFakeTty(options: FakeTtyOptions = {}): FakeTty {
  const queue = [...(options.lines ?? [])];
  const prompts: string[] = [];
  const written: string[] = [];
  const errors: string[] = [];
  return {
    prompts,
    written,
    errors,
    isInteractive: () => options.interactive ?? true,
    readLine(prompt, signal) {
      prompts.push(prompt);
      if (queue.length > 0) return Promise.resolve(queue.shift());
      if (signal.aborted) return Promise.resolve(undefined);
      return new Promise<string | undefined>((resolve) => {
        signal.addEventListener('abort', () => resolve(undefined), { once: true });
      });
    },
    write: (text) => void written.push(text),
    writeError: (text) => void errors.push(text),
  };
}

/** Thrown by `FakeProcess.exit` so `never` holds. Tests catch it or read `exits`. */
export class ExitSignal extends Error {
  readonly code: 0 | 1 | 2;
  constructor(code: 0 | 1 | 2) {
    super(`exit ${code}`);
    this.name = 'ExitSignal';
    this.code = code;
  }
}

export interface FakeProcessOptions {
  env?: Readonly<Record<string, string>>;
  argv?: readonly string[];
}

export interface FakeProcess extends Process {
  readonly stderrText: string[];
  readonly stdoutText: string[];
  readonly exits: (0 | 1 | 2)[];
  /** Calls every handler registered with `onFatal`. */
  triggerFatal(error: unknown): void;
  setEnv(name: string, value: string | undefined): void;
}

export function createFakeProcess(options: FakeProcessOptions = {}): FakeProcess {
  const env = new Map(Object.entries(options.env ?? {}));
  const argv = [...(options.argv ?? [])];
  const handlers: ((error: unknown) => void)[] = [];
  const stderrText: string[] = [];
  const stdoutText: string[] = [];
  const exits: (0 | 1 | 2)[] = [];
  return {
    stderrText,
    stdoutText,
    exits,
    env: (name) => env.get(name),
    argv: () => argv,
    onFatal: (handler) => void handlers.push(handler),
    exit(code): never {
      exits.push(code);
      throw new ExitSignal(code);
    },
    stderr: (text) => void stderrText.push(text),
    stdout: (text) => void stdoutText.push(text),
    triggerFatal(error) {
      for (const h of handlers) h(error);
    },
    setEnv(name, value) {
      if (value === undefined) env.delete(name);
      else env.set(name, value);
    },
  };
}
