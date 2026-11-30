// Injectable interfaces (Requirement 22.4). Decision logic is pure; all I/O goes through these.
// Production wiring lives only in `bin/*.ts`. Tests supply the in-memory fakes from `./testing/`.
import type { PushDeps } from './push-alert.js';

/** Epoch milliseconds. `sleep` is cancellable. Tests use a virtual clock that advances on sleep. */
export interface Clock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/** Transport failure kinds a Network implementation rejects with. */
export type NetworkErrorKind = 'timeout' | 'connect' | 'aborted';

/** Thrown (rejected) by `Network.request` on transport failure. Carries no response data. */
export class NetworkError extends Error {
  readonly kind: NetworkErrorKind;
  constructor(kind: NetworkErrorKind) {
    super(kind);
    this.name = 'NetworkError';
    this.kind = kind;
  }
}

/** A thin subset of fetch. The implementation applies the per-call timeout through the Clock. */
export interface Network {
  request(req: {
    method: 'GET' | 'POST';
    url: string;
    headers?: Readonly<Record<string, string>>;
    body?: string;
    timeoutMs: number;
  }): Promise<{ status: number; body: string; headers: Readonly<Record<string, string>> }>;
  // Rejects with NetworkError('timeout' | 'connect' | 'aborted') on transport failure.
}

export interface Fs {
  readFile(path: string, maxBytes: number): Promise<string>;
  writeFileAtomic(path: string, data: string, mode: number): Promise<void>; // temp file + rename
  appendFile(path: string, data: string, mode: number): Promise<void>;
  exists(path: string): Promise<boolean>;
  /** Removes the file. A file that is already gone is not an error. */
  remove(path: string): Promise<void>;
  mkdirp(path: string, mode: number): Promise<void>;
  realpath(path: string): Promise<string>;
  /** Like `realpath` but through the OS (`realpath.native`): expands Windows 8.3 short names. */
  realpathNative(path: string): Promise<string>;
  stat(path: string): Promise<{ size: number; mtimeMs: number; mode: number } | undefined>;
  cwd(): string;
  homedir(): string; // os.homedir(): USERPROFILE on Windows, HOME on POSIX
  isDirectory(path: string): Promise<boolean>;
  platform(): 'posix' | 'win32';
}

export interface RunResult {
  code: number | null;
  stdout: string;
  timedOut: boolean;
}

export interface ProcessRunner {
  /** execFile semantics: no shell, `args` is an array. `input` goes to stdin. Never rejects. */
  run(file: string, args: readonly string[], opts: { input?: string; timeoutMs: number }): Promise<RunResult>;
}

export type DpapiErrorCode = 'dpapi_unsupported' | 'dpapi_failed' | 'dpapi_timeout' | 'dpapi_bad_output';
export type DpapiResult = { ok: true; value: string } | { ok: false; code: DpapiErrorCode };

export interface Dpapi {
  protect(plainBase64: string): Promise<DpapiResult>; // returns blob base64
  unprotect(blobBase64: string): Promise<DpapiResult>; // returns plain base64
}

export interface Stdin {
  chunks(): AsyncIterable<Uint8Array>;
}

/** Reads one line from the terminal. `isInteractive` is false when stdin is not a TTY. */
export interface Tty {
  isInteractive(): boolean;
  readLine(prompt: string, signal: AbortSignal): Promise<string | undefined>; // undefined = EOF
  write(text: string): void;
  writeError(text: string): void;
}

export interface Process {
  env(name: string): string | undefined;
  argv(): readonly string[]; // arguments after the script path
  /** Registers a handler for uncaughtException and one for unhandledRejection. The value is never read. */
  onFatal(handler: (error: unknown) => void): void;
  exit(code: 0 | 1 | 2): never;
  stderr(text: string): void;
  stdout(text: string): void; // the Guard never calls this in this spec
}

export interface GuardDeps {
  clock: Clock;
  net: Network;
  fs: Fs;
  stdin: Stdin;
  proc: Process;
  runner?: ProcessRunner;
  /** Injected DPAPI. When absent and `runner` is set, the Guard builds one from the runner. */
  dpapi?: Dpapi;
  random: (bytes: number) => Uint8Array; // used for pairing codes only; the Seal makes nonces
  /**
   * Web Push for the approval alert. Absent: Telegram only. A factory receives the merged config's
   * `agentStore` (which may come from a `.env` file) and returns the deps for that store.
   */
  push?: PushDeps | PushDepsFactory;
}

/** Builds the push deps once the merged `GuardConfig.agentStore` is known. */
export type PushDepsFactory = (agentStore: string | undefined) => PushDeps;
