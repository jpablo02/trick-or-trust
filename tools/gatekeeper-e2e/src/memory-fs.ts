// The agent's file system for the end-to-end test: in memory, POSIX paths, so the run does not depend on DPAPI or on
// file modes of the host. The Library and the Registry use the real file system in a temporary directory instead.
import type { PayFs } from '@trick-or-trust/pay';

export interface MemoryFs extends PayFs {
  /** Every path read, in order. */
  readonly reads: string[];
  seed(path: string, data: string): void;
  text(path: string): string | undefined;
}

function errorWithCode(code: string): Error {
  const error = new Error(code);
  (error as { code?: string }).code = code;
  return error;
}

export function createMemoryFs(now: () => number): MemoryFs {
  const files = new Map<string, { data: string; mtimeMs: number; mode: number }>();
  const dirs = new Set<string>();
  const reads: string[] = [];
  return {
    reads,
    seed: (path, data) => void files.set(path, { data, mtimeMs: now(), mode: 0o600 }),
    text: (path) => files.get(path)?.data,
    async readFile(path, maxBytes) {
      reads.push(path);
      const file = files.get(path);
      if (file === undefined) throw errorWithCode('ENOENT');
      if (Buffer.byteLength(file.data, 'utf8') > maxBytes) throw errorWithCode('EFBIG');
      return file.data;
    },
    async writeFileAtomic(path, data, mode) {
      files.set(path, { data, mtimeMs: now(), mode });
    },
    async appendFile(path, data, mode) {
      files.set(path, { data: (files.get(path)?.data ?? '') + data, mtimeMs: now(), mode });
    },
    async exists(path) {
      return files.has(path) || dirs.has(path);
    },
    async mkdirp(path) {
      dirs.add(path);
    },
    realpath: async (path) => path,
    realpathNative: async (path) => path,
    async stat(path) {
      const file = files.get(path);
      return file === undefined
        ? undefined
        : { size: Buffer.byteLength(file.data, 'utf8'), mtimeMs: file.mtimeMs, mode: file.mode };
    },
    cwd: () => '/work',
    homedir: () => '/home/agent',
    isDirectory: async (path) => dirs.has(path),
    platform: () => 'posix',
    async createExclusive(path, data, mode) {
      if (files.has(path)) return 'exists';
      files.set(path, { data, mtimeMs: now(), mode });
      return 'created';
    },
    async remove(path) {
      files.delete(path);
    },
  };
}
