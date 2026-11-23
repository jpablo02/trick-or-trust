// In-memory fake ports for tests. They record every call so tests can assert on
// what was read, which git arguments ran, which URLs and headers were requested.
import type {
  AgentStatus,
  AgentStatusPort,
  ClockPort,
  EnvPort,
  FsPort,
  GitPort,
  LiveProcess,
  NetGetOptions,
  NetPort,
  NetResult,
  Ports,
  ProcessPort,
  ProcessRunResult,
  ReadResult,
} from '../ports.js';

export interface FakeFsOptions {
  readonly platform?: NodeJS.Platform;
  readonly homedir?: string;
  /** path -> text, or an explicit ReadResult (missing, too_large, not_utf8, error). */
  readonly files?: Readonly<Record<string, string | ReadResult>>;
  readonly dirs?: readonly string[];
  readonly mtimes?: Readonly<Record<string, number>>;
}

export interface FakeFs extends FsPort {
  readonly files: Map<string, string | ReadResult>;
  readonly dirs: Set<string>;
  readonly mtimes: Map<string, number>;
  /** Every readText/readTail call, in order. */
  readonly reads: { readonly op: 'readText' | 'readTail'; readonly path: string; readonly maxBytes: number }[];
}

export function createFakeFs(opts: FakeFsOptions = {}): FakeFs {
  const files = new Map<string, string | ReadResult>(Object.entries(opts.files ?? {}));
  const dirs = new Set<string>(opts.dirs ?? []);
  const mtimes = new Map<string, number>(Object.entries(opts.mtimes ?? {}));
  const reads: FakeFs['reads'] = [];
  const platform = opts.platform ?? 'win32';
  const homedir = opts.homedir ?? 'C:\\Users\\fake';

  const lookup = (path: string): ReadResult => {
    const entry = files.get(path);
    if (entry === undefined) return { kind: 'missing' };
    return typeof entry === 'string' ? { kind: 'ok', text: entry } : entry;
  };
  const byteLength = (text: string): number => Buffer.byteLength(text, 'utf8');

  return {
    files,
    dirs,
    mtimes,
    reads,
    platform: () => platform,
    homedir: () => homedir,
    readText: async (path, maxBytes) => {
      reads.push({ op: 'readText', path, maxBytes });
      const r = lookup(path);
      if (r.kind === 'ok' && byteLength(r.text) > maxBytes) return { kind: 'too_large' };
      return r;
    },
    readTail: async (path, maxBytes) => {
      reads.push({ op: 'readTail', path, maxBytes });
      const r = lookup(path);
      if (r.kind !== 'ok') return r;
      const buf = Buffer.from(r.text, 'utf8');
      if (buf.length <= maxBytes) return { kind: 'ok', text: r.text, truncated: false };
      return { kind: 'ok', text: buf.subarray(buf.length - maxBytes).toString('utf8'), truncated: true };
    },
    exists: async (path) => files.has(path) || dirs.has(path),
    isDirectory: async (path) => dirs.has(path),
    mtimeMs: async (path) => mtimes.get(path),
  };
}

export interface FakeGitOptions {
  /** undefined means git is missing or not a work tree. */
  readonly files?: readonly string[];
  /** Relative paths that count as ignored. */
  readonly ignored?: readonly string[];
  /** When true, isIgnored returns undefined. */
  readonly ignoreUnknown?: boolean;
}

export interface FakeGit extends GitPort {
  /** Argument arrays as the real adapter would pass them to `git`. */
  readonly calls: string[][];
}

export function createFakeGit(opts: FakeGitOptions = {}): FakeGit {
  const calls: string[][] = [];
  const ignored = new Set(opts.ignored ?? []);
  return {
    calls,
    listFiles: async (root) => {
      calls.push(['-C', root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z']);
      return opts.files;
    },
    isIgnored: async (root, relPath) => {
      calls.push(['-C', root, 'check-ignore', '-q', '--', relPath]);
      if (opts.ignoreUnknown === true || opts.files === undefined) return undefined;
      return ignored.has(relPath);
    },
  };
}

/** What a scripted URL does. `throw` throws an Error whose message contains `secret`. */
export type NetScript =
  | { readonly kind: 'response'; readonly status: number; readonly headers?: Readonly<Record<string, string>>; readonly body?: string }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'error' }
  | { readonly kind: 'throw'; readonly secret: string };

export interface FakeNet extends NetPort {
  /** Every request, with the URL, the headers and the options as received. */
  readonly requests: { readonly url: string; readonly headers: Readonly<Record<string, string>>; readonly opts: NetGetOptions }[];
  readonly urls: string[];
  /** Replace or add the script for a URL. */
  script(url: string, outcome: NetScript): void;
}

export function createFakeNet(
  scripts: Readonly<Record<string, NetScript>> = {},
  fallback: NetScript = { kind: 'error' },
): FakeNet {
  const table = new Map<string, NetScript>(Object.entries(scripts));
  const requests: FakeNet['requests'][number][] = [];
  const urls: string[] = [];
  return {
    requests,
    urls,
    script: (url, outcome) => {
      table.set(url, outcome);
    },
    get: async (url, opts): Promise<NetResult> => {
      urls.push(url);
      requests.push({ url, headers: { ...(opts.headers ?? {}) }, opts });
      const s = table.get(url) ?? fallback;
      switch (s.kind) {
        case 'response': {
          const base = { kind: 'response' as const, status: s.status, headers: new Headers(s.headers ?? {}) };
          return opts.readBody && s.body !== undefined ? { ...base, body: s.body } : base;
        }
        case 'timeout':
          return { kind: 'timeout' };
        case 'error':
          return { kind: 'error' };
        case 'throw':
          throw new Error(`request failed: ${s.secret}`);
      }
    },
  };
}

export interface FakeProcessOptions {
  /** pid -> alive; a missing pid gives undefined (cannot determine). */
  readonly alive?: Readonly<Record<number, boolean>>;
  /** undefined means the process list is unavailable. */
  readonly list?: readonly LiveProcess[];
  /** "file arg arg" -> result; a missing key gives undefined (cannot start). */
  readonly runs?: Readonly<Record<string, ProcessRunResult>>;
}

export interface FakeProcess extends ProcessPort {
  readonly isAliveCalls: number[];
  /** Number of list() calls. */
  readonly listCalls: { count: number };
  readonly runCalls: { readonly file: string; readonly args: readonly string[] }[];
}

export function createFakeProcess(opts: FakeProcessOptions = {}): FakeProcess {
  const isAliveCalls: number[] = [];
  const listCalls = { count: 0 };
  const runCalls: FakeProcess['runCalls'][number][] = [];
  return {
    isAliveCalls,
    listCalls,
    runCalls,
    isAlive: async (pid) => {
      isAliveCalls.push(pid);
      return opts.alive?.[pid];
    },
    list: async () => {
      listCalls.count += 1;
      return opts.list;
    },
    run: async (file, args) => {
      runCalls.push({ file, args: [...args] });
      return opts.runs?.[[file, ...args].join(' ')];
    },
  };
}

export function createFakeClock(startMs = 0): ClockPort & { set(ms: number): void } {
  let now = startMs;
  return {
    now: () => now,
    set: (ms) => {
      now = ms;
    },
  };
}

export function createFakeEnv(vars: Readonly<Record<string, string>> = {}): EnvPort {
  return { get: (name) => vars[name] };
}

export function createFakeAgent(status?: AgentStatus): AgentStatusPort & { readonly calls: { count: number } } {
  const calls = { count: 0 };
  const value: AgentStatus = status ?? { keyReadable: false, binding: 'unknown' };
  return {
    calls,
    read: async () => {
      calls.count += 1;
      return value;
    },
  };
}

export interface FakePorts extends Ports {
  readonly fs: FakeFs;
  readonly git: FakeGit;
  readonly net: FakeNet;
  readonly process: FakeProcess;
}

export function createFakePorts(overrides: Partial<Ports> & {
  readonly fsOptions?: FakeFsOptions;
  readonly gitOptions?: FakeGitOptions;
} = {}): FakePorts {
  const { fsOptions, gitOptions, ...ports } = overrides;
  return {
    fs: createFakeFs(fsOptions),
    git: createFakeGit(gitOptions),
    net: createFakeNet(),
    process: createFakeProcess(),
    clock: createFakeClock(),
    env: createFakeEnv(),
    agent: createFakeAgent(),
    ...ports,
  } as FakePorts;
}
