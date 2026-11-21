// Real Stdin, Process and Tty adapters.
import { createInterface } from 'node:readline';
import type { Process, Stdin, Tty } from '../deps.js';

export function createStdin(stream: NodeJS.ReadableStream = process.stdin): Stdin {
  return {
    async *chunks() {
      for await (const chunk of stream) {
        yield typeof chunk === 'string' ? new TextEncoder().encode(chunk) : (chunk as Uint8Array);
      }
    },
  };
}

export function createProcess(): Process {
  return {
    env: (name) => process.env[name],
    argv: () => process.argv.slice(2),
    onFatal(handler) {
      process.on('uncaughtException', handler);
      process.on('unhandledRejection', handler);
    },
    exit: (code) => process.exit(code),
    stderr: (text) => void process.stderr.write(text),
    stdout: (text) => void process.stdout.write(text),
  };
}

export function createTty(): Tty {
  return {
    isInteractive: () => process.stdin.isTTY === true,
    readLine(prompt, signal) {
      return new Promise<string | undefined>((resolve) => {
        if (signal.aborted) {
          resolve(undefined);
          return;
        }
        const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: false });
        let answered = false;
        const finish = (value: string | undefined): void => {
          if (answered) return;
          answered = true;
          signal.removeEventListener('abort', onAbort);
          rl.close();
          resolve(value);
        };
        const onAbort = (): void => finish(undefined);
        signal.addEventListener('abort', onAbort, { once: true });
        rl.once('line', (line) => finish(line));
        rl.once('close', () => finish(undefined));
        process.stderr.write(prompt);
      });
    },
    write: (text) => void process.stdout.write(text),
    writeError: (text) => void process.stderr.write(text),
  };
}
