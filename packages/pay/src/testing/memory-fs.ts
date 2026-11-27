// Test support only: in-memory `PayFs` and a virtual clock. Never imported by production code.
// The Guard's own fakes are not exported by `@trick-or-trust/guard`, so the pay package keeps its own.
import type { Clock } from '@trick-or-trust/guard';
import type { PayFs } from '../deps.js';

export interface VirtualClock extends Clock {
  /** Moves time forward without sleeping. */
  advance(ms: number): void;
  set(ms: number): void;
}

/** `sleep` advances the virtual time at once, so a retry loop with a 5 s limit runs in no real time. */
export function createVirtualClock(start = 1_800_000_000_000): VirtualClock {
  let now = start;
  return {
    now: () => now,
    async sleep(ms, signal) {
      if (signal?.aborted === true) throw new Error('aborted');
      await Promise.resolve();
      now += Math.max(0, ms);
    },
    advance(ms) {
      now += ms;
    },
    set(ms) {
      now = ms;
    },
  };
}

export interface MemoryFile {
  data: string;
  mtimeMs: number;
  mode: number;
}

export type Operation = 'exists' | 'read' | 'write' | 'append' | 'create' | 'remove' | 'stat' | 'mkdirp';

export interface MemoryPayFsOptions {
  readonly clock?: Pick<Clock, 'now'>;
  readonly platform?: 'posix' | 'win32';
  readonly homedir?: string;
  /** Extra microtask turns before each operation, to interleave concurrent callers. */
  readonly jitter?: () => number;
}

export interface MemoryPayFs extends PayFs {
  readonly files: Map<string, MemoryFile>;
  /** Every operation in order, as `<operation> <path>`. */
  readonly log: string[];
  /** Makes an operation reject when the predicate returns true. */
  failWhen(predicate: ((operation: Operation, path: string) => boolean) | undefined): void;
  seed(path: string, data: string, mtimeMs?: number): void;
  text(path: string): string | undefined;
}

function errorWithCode(code: string): Error {
  const error = new Error(code);
  (error as { code?: string }).code = code;
  return error;
}

export function createMemoryPayFs(options: MemoryPayFsOptions = {}): MemoryPayFs {
  const files = new Map<string, MemoryFile>();
  const dirs = new Set<string>();
  const log: string[] = [];
  const clock = options.clock ?? { now: () => 0 };
  const platform = options.platform ?? 'posix';
  let failing: ((operation: Operation, path: string) => boolean) | undefined;

  const enter = async (operation: Operation, path: string): Promise<void> => {
    log.push(`${operation} ${path}`);
    const turns = options.jitter?.() ?? 0;
    for (let i = 0; i < turns; i += 1) await Promise.resolve();
    await Promise.resolve();
    if (failing?.(operation, path) === true) throw errorWithCode('EIO');
  };

  return {
    files,
    log,
    failWhen(predicate) {
      failing = predicate;
    },
    seed(path, data, mtimeMs) {
      files.set(path, { data, mtimeMs: mtimeMs ?? clock.now(), mode: 0o600 });
    },
    text: (path) => files.get(path)?.data,
    async readFile(path, maxBytes) {
      await enter('read', path);
      const file = files.get(path);
      if (file === undefined) throw errorWithCode('ENOENT');
      if (Buffer.byteLength(file.data, 'utf8') > maxBytes) throw errorWithCode('EFBIG');
      return file.data;
    },
    async writeFileAtomic(path, data, mode) {
      await enter('write', path);
      files.set(path, { data, mtimeMs: clock.now(), mode });
    },
    async appendFile(path, data, mode) {
      await enter('append', path);
      const file = files.get(path);
      files.set(path, { data: (file?.data ?? '') + data, mtimeMs: clock.now(), mode });
    },
    async exists(path) {
      await enter('exists', path);
      return files.has(path) || dirs.has(path);
    },
    async mkdirp(path) {
      await enter('mkdirp', path);
      dirs.add(path);
    },
    realpath: async (path) => path,
    realpathNative: async (path) => path,
    async stat(path) {
      await enter('stat', path);
      const file = files.get(path);
      return file === undefined
        ? undefined
        : { size: Buffer.byteLength(file.data, 'utf8'), mtimeMs: file.mtimeMs, mode: file.mode };
    },
    cwd: () => (platform === 'win32' ? 'C:\\work' : '/work'),
    homedir: () => options.homedir ?? (platform === 'win32' ? 'C:\\Users\\bob' : '/home/bob'),
    isDirectory: async (path) => dirs.has(path),
    platform: () => platform,
    async createExclusive(path, data, mode) {
      await enter('create', path);
      if (files.has(path)) return 'exists';
      files.set(path, { data, mtimeMs: clock.now(), mode });
      return 'created';
    },
    async remove(path) {
      await enter('remove', path);
      files.delete(path);
    },
  };
}
