// Port interfaces. Checks do all I/O through these, never through node APIs.
// FsPort has no write method: the Doctor is read-only.

export type ReadResult =
  | { readonly kind: 'ok'; readonly text: string; readonly truncated?: boolean }
  | { readonly kind: 'missing' }
  | { readonly kind: 'too_large' }
  | { readonly kind: 'not_utf8' }
  | { readonly kind: 'error' };

export interface FsPort {
  platform(): NodeJS.Platform;
  homedir(): string;
  readText(path: string, maxBytes: number): Promise<ReadResult>;
  /** The ok result carries `truncated: boolean` (true when the file was larger than the window). */
  readTail(path: string, maxBytes: number): Promise<ReadResult>;
  exists(path: string): Promise<boolean>;
  isDirectory(path: string): Promise<boolean>;
  mtimeMs(path: string): Promise<number | undefined>;
}

export interface GitPort {
  /** undefined when git is missing or the directory is not a work tree. */
  listFiles(root: string): Promise<readonly string[] | undefined>;
  /** `git check-ignore -q`; undefined when it cannot be determined. */
  isIgnored(root: string, relPath: string): Promise<boolean | undefined>;
}

export interface NetGetOptions {
  readonly timeoutMs: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly readBody: boolean;
}

export type NetResult =
  | { readonly kind: 'response'; readonly status: number; readonly headers: Headers; readonly body?: string }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'error' };

export interface NetPort {
  get(url: string, opts: NetGetOptions): Promise<NetResult>;
}

export interface LiveProcess {
  readonly exePath: string;
  readonly startedAtMs: number;
}

export interface ProcessRunResult {
  readonly exitCode: number;
  readonly stdout: string;
}

export interface ProcessPort {
  /** true or false for a PID, undefined when it cannot be determined. */
  isAlive(pid: number): Promise<boolean | undefined>;
  /** Live processes; undefined when the list is unavailable. Never printed. */
  list(): Promise<readonly LiveProcess[] | undefined>;
  /** Runs a fixed command with an argument array (no shell); undefined when it cannot start. Used for `pnpm --version`. */
  run(file: string, args: readonly string[]): Promise<ProcessRunResult | undefined>;
}

export interface ClockPort {
  now(): number;
}

export interface EnvPort {
  get(name: string): string | undefined;
}

export interface AgentStatus {
  readonly keyReadable: boolean;
  readonly protection?: 'strong' | 'weak' | 'mode-only';
  readonly binding: 'valid' | 'not-valid' | 'none' | 'unreadable' | 'unknown';
  readonly expires?: string;
}

export interface AgentStatusPort {
  read(): Promise<AgentStatus>;
}

export interface Ports {
  readonly fs: FsPort;
  readonly git: GitPort;
  readonly net: NetPort;
  readonly process: ProcessPort;
  readonly clock: ClockPort;
  readonly env: EnvPort;
  readonly agent: AgentStatusPort;
}
