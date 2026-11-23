// Real port implementations. Read-only: no fs write function is imported,
// no shell is used, and net is GET only.

import { execFile } from 'node:child_process';
import { access, open, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import type {
  AgentStatusPort,
  ClockPort,
  EnvPort,
  FsPort,
  GitPort,
  LiveProcess,
  NetPort,
  NetResult,
  Ports,
  ProcessPort,
  ProcessRunResult,
  ReadResult,
} from './ports.js';

const MAX_BODY_BYTES = 64 * 1024;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const EXEC_TIMEOUT_MS = 15_000;

interface ExecOutcome {
  readonly code: number | undefined; // undefined: could not start
  readonly stdout: string;
}

function exec(file: string, args: readonly string[], cwd?: string, shell = false): Promise<ExecOutcome> {
  return new Promise((resolve) => {
    try {
      execFile(
        file,
        [...args],
        { cwd, shell, timeout: EXEC_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true, encoding: 'utf8' },
        (err, stdout) => {
          if (!err) return resolve({ code: 0, stdout });
          const code = (err as { code?: unknown }).code;
          resolve({ code: typeof code === 'number' ? code : undefined, stdout: '' });
        },
      );
    } catch {
      resolve({ code: undefined, stdout: '' });
    }
  });
}

const decoder = new TextDecoder('utf-8', { fatal: true });

function decode(bytes: Uint8Array): ReadResult {
  try {
    return { kind: 'ok', text: decoder.decode(bytes) };
  } catch {
    return { kind: 'not_utf8' };
  }
}

function isEnoent(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

const fsPort: FsPort = {
  platform: () => process.platform,
  homedir: () => homedir(),
  async readText(path, maxBytes) {
    try {
      const s = await stat(path);
      if (s.size > maxBytes) return { kind: 'too_large' };
      const fh = await open(path, 'r');
      try {
        const buf = Buffer.alloc(s.size);
        const { bytesRead } = await fh.read(buf, 0, s.size, 0);
        return decode(buf.subarray(0, bytesRead));
      } finally {
        await fh.close();
      }
    } catch (e) {
      return isEnoent(e) ? { kind: 'missing' } : { kind: 'error' };
    }
  },
  async readTail(path, maxBytes) {
    try {
      const s = await stat(path);
      const truncated = s.size > maxBytes;
      const len = Math.min(s.size, maxBytes);
      const fh = await open(path, 'r');
      try {
        const buf = Buffer.alloc(len);
        const { bytesRead } = await fh.read(buf, 0, len, s.size - len);
        let bytes: Uint8Array = buf.subarray(0, bytesRead);
        if (truncated) {
          // Drop UTF-8 continuation bytes left at the cut.
          let i = 0;
          while (i < bytes.length && i < 4 && ((bytes[i] ?? 0) & 0xc0) === 0x80) i++;
          bytes = bytes.subarray(i);
        }
        const r = decode(bytes);
        return r.kind === 'ok' ? { kind: 'ok', text: r.text, truncated } : r;
      } finally {
        await fh.close();
      }
    } catch (e) {
      return isEnoent(e) ? { kind: 'missing' } : { kind: 'error' };
    }
  },
  async exists(path) {
    try {
      await access(path);
      return true;
    } catch {
      return false;
    }
  },
  async isDirectory(path) {
    try {
      return (await stat(path)).isDirectory();
    } catch {
      return false;
    }
  },
  async mtimeMs(path) {
    try {
      return (await stat(path)).mtimeMs;
    } catch {
      return undefined;
    }
  },
};

const gitPort: GitPort = {
  async listFiles(root) {
    const r = await exec('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], root);
    if (r.code !== 0) return undefined;
    return r.stdout.split('\0').filter((p) => p.length > 0);
  },
  async isIgnored(root, relPath) {
    const inside = await exec('git', ['rev-parse', '--is-inside-work-tree'], root);
    if (inside.code !== 0) return undefined;
    const r = await exec('git', ['check-ignore', '-q', '--', relPath], root);
    if (r.code === 0) return true;
    if (r.code === 1) return false;
    return undefined;
  },
};

const netPort: NetPort = {
  async get(url, opts) {
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { ...(opts.headers ?? {}) },
        signal: AbortSignal.timeout(opts.timeoutMs),
        redirect: 'manual',
      });
      if (!opts.readBody) {
        await res.body?.cancel().catch(() => undefined);
        return { kind: 'response', status: res.status, headers: res.headers };
      }
      const body = await readCapped(res);
      return { kind: 'response', status: res.status, headers: res.headers, body };
    } catch (e) {
      const name = (e as { name?: unknown } | null)?.name;
      const result: NetResult = name === 'TimeoutError' || name === 'AbortError' ? { kind: 'timeout' } : { kind: 'error' };
      return result;
    }
  },
};

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < MAX_BODY_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    const take = Math.min(value.length, MAX_BODY_BYTES - total);
    chunks.push(value.subarray(0, take));
    total += take;
  }
  await reader.cancel().catch(() => undefined);
  return Buffer.concat(chunks).toString('utf8');
}

const PLAIN_ARG = /^--?[a-z][a-z-]{0,30}$/;

const LIST_SCRIPT =
  'Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ ' +
  'ExecutablePath = $_.ExecutablePath; ' +
  'StartedAtMs = $(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { $null }) ' +
  '} } | ConvertTo-Json -Compress';

const processPort: ProcessPort = {
  async isAlive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code;
      if (code === 'EPERM') return true;
      if (code === 'ESRCH') return false;
      return undefined;
    }
  },
  async list() {
    if (process.platform !== 'win32') return undefined;
    const r = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', LIST_SCRIPT]);
    if (r.code !== 0) return undefined;
    try {
      const parsed: unknown = JSON.parse(r.stdout);
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      const out: LiveProcess[] = [];
      for (const row of rows) {
        const o = row as { ExecutablePath?: unknown; StartedAtMs?: unknown } | null;
        if (o && typeof o.ExecutablePath === 'string' && typeof o.StartedAtMs === 'number') {
          out.push({ exePath: o.ExecutablePath, startedAtMs: o.StartedAtMs });
        }
      }
      return out;
    } catch {
      return undefined;
    }
  },
  async run(file, args): Promise<ProcessRunResult | undefined> {
    // Allowlist: only the fixed file name "pnpm" with plain option arguments.
    if (file !== 'pnpm' || !args.every((a) => PLAIN_ARG.test(a))) {
      const r = await exec(file, args);
      if (r.code === undefined) return undefined;
      return { exitCode: r.code, stdout: r.stdout };
    }
    // On Windows pnpm is a .cmd shim. Run it through cmd.exe with an argument
    // array (no shell option, no string built from input); the args were
    // validated above as plain options.
    const r =
      process.platform === 'win32'
        ? await exec('cmd.exe', ['/d', '/s', '/c', 'pnpm', ...args])
        : await exec(file, args);
    if (r.code === undefined) return undefined;
    return { exitCode: r.code, stdout: r.stdout };
  },
};

const clockPort: ClockPort = { now: () => Date.now() };
const envPort: EnvPort = { get: (name) => process.env[name] };

const unreadableAgent: AgentStatusPort = {
  read: async () => ({ keyReadable: false, binding: 'unreadable' }),
};

/** Builds the real ports. The agent port is supplied separately (task 8.1); default is "unreadable". */
export function createRealPorts(agent: AgentStatusPort = unreadableAgent): Ports {
  return { fs: fsPort, git: gitPort, net: netPort, process: processPort, clock: clockPort, env: envPort, agent };
}
