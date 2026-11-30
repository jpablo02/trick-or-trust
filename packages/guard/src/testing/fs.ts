// Test support only. In-memory `Fs` with symbolic links, drive letters (win32), file modes and a
// per-method fault switch. Paths use `/` internally; on win32 both separators are accepted and
// comparisons ignore case, while `realpath` returns the case the node was created with.
import type { Fs } from '../deps.js';

export class FsError extends Error {
  readonly code: string;
  constructor(code: string, path: string) {
    super(`${code}: ${path}`);
    this.name = 'FsError';
    this.code = code;
  }
}

export type FsMethod = keyof Fs;

type Node =
  | { kind: 'file'; data: string; mode: number; mtimeMs: number }
  | { kind: 'dir'; mode: number; mtimeMs: number }
  | { kind: 'symlink'; target: string; mode: number; mtimeMs: number };

export interface MemoryFsOptions {
  platform?: 'posix' | 'win32';
  cwd?: string;
  homedir?: string;
  /** win32 only: existing drive letters, upper case without colon. Default ['C']. */
  drives?: readonly string[];
  /** Time source for mtimeMs. Default constant 0. */
  now?: () => number;
}

export interface MemoryFs extends Fs {
  /** Makes every later call of `method` reject with `error` (default FsError('EIO')). `times` limits the count. */
  fail(method: FsMethod, error?: Error, times?: number): void;
  clearFaults(): void;
  /** Seeds without faults or checks. Creates missing parent directories. */
  seedFile(path: string, data: string, mode?: number): void;
  seedDir(path: string, mode?: number): void;
  seedSymlink(path: string, target: string): void;
  /** Directory junction (win32). Resolves like a symlink. */
  seedJunction(path: string, target: string): void;
  /**
   * Registers an 8.3 short-name alias for an existing long path (e.g. `C:\PROGRA~1` for `C:\Program Files`).
   * `realpathNative` expands it; `realpath` keeps the alias text, like Node's JS realpath.
   */
  seedShortName(alias: string, longPath: string): void;
  /** Raw content or undefined, following symlinks. */
  read(path: string): string | undefined;
  modeOf(path: string): number | undefined;
  /** Number of calls per method. */
  readonly calls: Readonly<Record<string, number>>;
  /** Display paths of every node. */
  list(): string[];
}

interface Resolved {
  display: string;
  key: string;
  node: Node | undefined;
}

const MAX_LINKS = 40;

export function createMemoryFs(options: MemoryFsOptions = {}): MemoryFs {
  const platform = options.platform ?? 'posix';
  const win = platform === 'win32';
  const drives = new Set((options.drives ?? ['C']).map((d) => d.toUpperCase()));
  const now = options.now ?? ((): number => 0);
  const cwdValue = options.cwd ?? (win ? 'C:\\work' : '/work');
  const homeValue = options.homedir ?? (win ? 'C:\\Users\\tester' : '/home/tester');
  const nodes = new Map<string, { display: string; node: Node }>();
  const aliases = new Map<string, string>(); // key of 8.3 alias path -> long path
  const faults = new Map<string, { error: Error; times: number }>();
  const calls: Record<string, number> = {};

  const keyOf = (display: string): string => (win ? display.toLowerCase() : display);

  /** Splits into root ('/' or 'C:') and segments, after resolving `.`/`..` and relative paths against cwd. */
  const split = (path: string, base: string): { root: string; segs: string[] } => {
    const p = win ? path.replaceAll('\\', '/') : path;
    const drive = win ? /^([A-Za-z]):(\/|$)/.exec(p) : null;
    let root: string;
    let rest: string;
    if (drive !== null) {
      root = `${(drive[1] as string).toUpperCase()}:`;
      rest = p.slice(2);
    } else if (p.startsWith('/')) {
      root = win ? (split(base, base).root) : '/';
      rest = p;
    } else {
      const b = split(base, base);
      return normalize(b.root, [...b.segs, ...p.split('/')]);
    }
    return normalize(root, rest.split('/'));
  };
  const normalize = (root: string, parts: string[]): { root: string; segs: string[] } => {
    const segs: string[] = [];
    for (const s of parts) {
      if (s === '' || s === '.') continue;
      if (s === '..') segs.pop();
      else segs.push(s);
    }
    return { root, segs };
  };
  const join = (root: string, segs: readonly string[]): string => {
    if (win) return segs.length === 0 ? `${root}\\` : `${root}\\${segs.join('\\')}`;
    return `/${segs.join('/')}`;
  };

  const rootExists = (root: string): boolean => (win ? drives.has(root.slice(0, 1)) : true);

  /** Resolves symlinks in every component. `followLast` false keeps a final symlink. */
  const resolve = (path: string, followLast = true, mode: { usedAlias: boolean } = { usedAlias: false }): Resolved => {
    let { root, segs } = split(path, cwdValue);
    let hops = 0;
    for (;;) {
      if (!rootExists(root)) return { display: join(root, segs), key: keyOf(join(root, segs)), node: undefined };
      let restart = false;
      for (let i = 0; i < segs.length; i++) {
        const prefix = join(root, segs.slice(0, i + 1));
        const aliasTarget = aliases.get(keyOf(prefix));
        if (aliasTarget !== undefined) {
          if (++hops > MAX_LINKS) throw new FsError('ELOOP', path);
          mode.usedAlias = true;
          const t = split(aliasTarget, cwdValue);
          root = t.root;
          segs = [...t.segs, ...segs.slice(i + 1)];
          restart = true;
          break;
        }
        const entry = nodes.get(keyOf(prefix));
        const isLast = i === segs.length - 1;
        if (entry?.node.kind === 'symlink' && (!isLast || followLast)) {
          if (++hops > MAX_LINKS) throw new FsError('ELOOP', path);
          const parent = join(root, segs.slice(0, i));
          const t = split(entry.node.target, parent);
          root = t.root;
          segs = [...t.segs, ...segs.slice(i + 1)];
          restart = true;
          break;
        }
        if (entry !== undefined && entry.node.kind === 'file' && !isLast) {
          throw new FsError('ENOTDIR', path);
        }
        if (entry !== undefined) segs = [...segs.slice(0, i), entry.display.split(win ? '\\' : '/').pop() as string, ...segs.slice(i + 1)];
      }
      if (restart) continue;
      const display = join(root, segs);
      const key = keyOf(display);
      const node = segs.length === 0 && rootExists(root) ? rootNode : nodes.get(key)?.node;
      return { display, key, node };
    }
  };
  const rootNode: Node = { kind: 'dir', mode: 0o755, mtimeMs: 0 };

  const parentOf = (display: string): string => {
    const { root, segs } = split(display, cwdValue);
    return join(root, segs.slice(0, -1));
  };

  const ensureDirs = (display: string, mode: number): void => {
    const { root, segs } = split(display, cwdValue);
    for (let i = 1; i <= segs.length; i++) {
      const d = join(root, segs.slice(0, i));
      const r = resolve(d);
      if (r.node === undefined) nodes.set(r.key, { display: r.display, node: { kind: 'dir', mode, mtimeMs: now() } });
      else if (r.node.kind !== 'dir') throw new FsError('ENOTDIR', display);
    }
  };

  const enter = (method: FsMethod, path?: string): void => {
    calls[method] = (calls[method] ?? 0) + 1;
    const f = faults.get(method);
    if (f === undefined) return;
    if (f.times !== Infinity && --f.times <= 0) faults.delete(method);
    void path;
    throw f.error;
  };

  const requireParentDir = (display: string, original: string): void => {
    const p = resolve(parentOf(display));
    if (p.node === undefined) throw new FsError('ENOENT', original);
    if (p.node.kind !== 'dir') throw new FsError('ENOTDIR', original);
  };

  const writeNode = (path: string, data: string, mode: number, append: boolean): void => {
    const r = resolve(path);
    if (r.node?.kind === 'dir') throw new FsError('EISDIR', path);
    requireParentDir(r.display, path);
    if (r.node?.kind === 'file') {
      r.node.data = append ? r.node.data + data : data;
      r.node.mtimeMs = now();
      if (!append) r.node.mode = mode;
      return;
    }
    nodes.set(r.key, { display: r.display, node: { kind: 'file', data, mode, mtimeMs: now() } });
  };

  const api: MemoryFs = {
    calls,
    async readFile(path, maxBytes) {
      enter('readFile', path);
      const r = resolve(path);
      if (r.node === undefined) throw new FsError('ENOENT', path);
      if (r.node.kind === 'dir') throw new FsError('EISDIR', path);
      if (r.node.kind !== 'file') throw new FsError('ENOENT', path);
      if (Buffer.byteLength(r.node.data, 'utf8') > maxBytes) throw new FsError('EFBIG', path);
      return r.node.data;
    },
    async writeFileAtomic(path, data, mode) {
      enter('writeFileAtomic', path);
      writeNode(path, data, mode, false);
    },
    async appendFile(path, data, mode) {
      enter('appendFile', path);
      writeNode(path, data, mode, true);
    },
    async exists(path) {
      enter('exists', path);
      return resolve(path).node !== undefined;
    },
    async remove(path) {
      enter('remove', path);
      const r = resolve(path, false);
      if (r.node === undefined) return;
      if (r.node.kind === 'dir') throw new FsError('EISDIR', path);
      nodes.delete(r.key);
    },
    async mkdirp(path, mode) {
      enter('mkdirp', path);
      ensureDirs(resolve(path).display, mode);
    },
    async realpath(path) {
      enter('realpath', path);
      const mode = { usedAlias: false };
      const r = resolve(path, true, mode);
      if (r.node === undefined) throw new FsError('ENOENT', path);
      if (!mode.usedAlias) return r.display;
      const { root, segs } = split(path, cwdValue);
      return join(root, segs);
    },
    async realpathNative(path) {
      enter('realpathNative', path);
      const r = resolve(path);
      if (r.node === undefined) throw new FsError('ENOENT', path);
      return r.display;
    },
    async stat(path) {
      enter('stat', path);
      const r = resolve(path);
      if (r.node === undefined) return undefined;
      const size = r.node.kind === 'file' ? Buffer.byteLength(r.node.data, 'utf8') : 0;
      return { size, mtimeMs: r.node.mtimeMs, mode: r.node.mode };
    },
    cwd() {
      calls['cwd'] = (calls['cwd'] ?? 0) + 1;
      return cwdValue;
    },
    homedir() {
      calls['homedir'] = (calls['homedir'] ?? 0) + 1;
      return homeValue;
    },
    async isDirectory(path) {
      enter('isDirectory', path);
      return resolve(path).node?.kind === 'dir';
    },
    platform: () => platform,

    fail(method, error, times = Infinity) {
      faults.set(method, { error: error ?? new FsError('EIO', method), times });
    },
    clearFaults() {
      faults.clear();
    },
    seedFile(path, data, mode = 0o644) {
      const r = resolve(path);
      ensureDirs(parentOf(r.display), 0o755);
      nodes.set(r.key, { display: r.display, node: { kind: 'file', data, mode, mtimeMs: now() } });
    },
    seedDir(path, mode = 0o755) {
      ensureDirs(resolve(path).display, mode);
    },
    seedSymlink(path, target) {
      const r = resolve(path, false);
      ensureDirs(parentOf(r.display), 0o755);
      nodes.set(r.key, { display: r.display, node: { kind: 'symlink', target, mode: 0o777, mtimeMs: now() } });
    },
    seedJunction(path, target) {
      api.seedSymlink(path, target);
    },
    seedShortName(alias, longPath) {
      const { root, segs } = split(alias, cwdValue);
      aliases.set(keyOf(join(root, segs)), longPath);
    },
    read(path) {
      const n = resolve(path).node;
      return n?.kind === 'file' ? n.data : undefined;
    },
    modeOf(path) {
      return resolve(path).node?.mode;
    },
    list: () => [...nodes.values()].map((e) => e.display).sort(),
  };
  return api;
}
