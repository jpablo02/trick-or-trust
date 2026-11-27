// Test support only: a `CommandDeps` over the memory file system, with collected output and a fake Relay.
import type { Dpapi, Network, ProcessRunner } from '@trick-or-trust/guard';
import { NetworkError } from '@trick-or-trust/guard';
import type { CommandDeps } from '../cli/common.js';
import { createMemoryPayFs, createVirtualClock, type MemoryPayFs, type VirtualClock } from './memory-fs.js';

export interface Collected {
  readonly stdout: string[];
  readonly stderr: string[];
  /** Everything the command printed, both streams. */
  all(): string;
}

export function collectOut(): { out: CommandDeps['out']; collected: Collected } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    out: { write: (text) => void stdout.push(text), writeError: (text) => void stderr.push(text) },
    collected: { stdout, stderr, all: () => [...stdout, ...stderr].join('') },
  };
}

export interface CommandWorldOptions {
  readonly platform?: 'posix' | 'win32';
  readonly env?: Readonly<Record<string, string>>;
  readonly net?: Network;
  readonly dpapi?: Dpapi;
  readonly runner?: ProcessRunner;
  readonly stdin?: string;
  readonly start?: number;
}

export interface CommandWorld {
  readonly deps: CommandDeps;
  readonly fs: MemoryPayFs;
  readonly clock: VirtualClock;
  readonly collected: Collected;
}

export function createCommandWorld(options: CommandWorldOptions = {}): CommandWorld {
  const clock = createVirtualClock(options.start);
  const fs = createMemoryPayFs({ clock, platform: options.platform ?? 'posix' });
  const { out, collected } = collectOut();
  const env = options.env ?? {};
  let counter = 0;
  const deps: CommandDeps = {
    fs,
    proc: { env: (name) => env[name] },
    out,
    clock,
    net: options.net ?? { request: async () => Promise.reject(new NetworkError('connect')) },
    stdin: { chunks: async function* () { if (options.stdin !== undefined) yield new TextEncoder().encode(options.stdin); } },
    random: (bytes) => Uint8Array.from({ length: bytes }, (_, i) => (counter++ + i) & 255),
    ...(options.runner !== undefined ? { runner: options.runner } : {}),
    ...(options.dpapi !== undefined ? { dpapi: options.dpapi } : {}),
  };
  return { deps, fs, clock, collected };
}

const ok = (stdout = '') => ({ code: 0, stdout, timedOut: false });

/** A runner that answers the ACL tools the way a hardened store looks (same shape the Guard's status tests use). */
export function aclRunner(): ProcessRunner {
  const user = 'PC\\tester';
  const system = 'NT AUTHORITY\\SYSTEM';
  return {
    async run(file, args) {
      if (file.endsWith('whoami.exe')) return ok(`"${user}","S-1-5-21-1-2-3-1001"\r\n`);
      if (file.endsWith('powershell.exe')) return ok(`${user}\r\n${system}\r\n`);
      if (args.length > 1) return ok();
      const path = args[0] ?? '';
      const aces = /\.(json|lock|log)$/.test(path) ? [`${user}:(F)`, `${system}:(F)`] : [`${user}:(OI)(CI)(F)`, `${system}:(OI)(CI)(F)`];
      return ok([`${path} ${aces[0]}`, ...aces.slice(1).map((a) => `       ${a}`), '', 'Successfully processed 1 files'].join('\r\n'));
    },
  };
}
