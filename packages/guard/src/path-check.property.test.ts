// Property tests for the full Guard flow in `--check-paths` mode and for the mention check.
// They drive `runGuard` with fakes: no Relay, no Telegram, no real file system, no LLM.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { GuardDeps } from './deps.js';
import { runGuard } from './guard.js';
import {
  createFakeProcess,
  createFakeStdin,
  createMemoryFs,
  createScriptedNetwork,
  createVirtualClock,
  FsError,
  type MemoryFs,
  type ScriptedNetwork,
} from './testing/index.js';

const HOME = 'C:\\Users\\me';
const STORE = `${HOME}\\.trick-or-trust\\agent`;
const LOG_DIR = 'C:\\logs';
const LOG = `${LOG_DIR}\\guard.log`;
const ENV: Record<string, string> = {
  TTT_AGENT_STORE: STORE,
  TTT_GUARD_LOG: LOG,
  TTT_RELAY_ORIGIN: 'https://relay.example',
  TTT_WALLET_URL: 'https://wallet.example',
  TTT_TELEGRAM_BOT_TOKEN: '123456:SECRET-TOKEN',
  TTT_TELEGRAM_CHAT_ID: '4242',
  USERPROFILE: HOME,
  HOME,
};
const RUNS = { numRuns: 120 };

interface Run {
  code: 0 | 2;
  fs: MemoryFs;
  net: ScriptedNetwork;
  stderr: string;
  before: string[];
  log: string | undefined;
}

interface RunOptions {
  argv: string[];
  stdin: string;
  setup?: (fs: MemoryFs) => void;
}

function world(): MemoryFs {
  const fs = createMemoryFs({ platform: 'win32', cwd: 'C:\\work', homedir: HOME });
  for (const f of ['agent-key.json', 'binding.json']) fs.seedFile(`${STORE}\\${f}`, '{}');
  fs.seedFile(`${STORE}-other\\x.json`, '{}');
  fs.seedFile('C:\\work\\a.ts', 'x');
  fs.seedFile(`${HOME}\\Documents\\d.txt`, 'x');
  return fs;
}

async function run(options: RunOptions): Promise<Run> {
  const fs = world();
  options.setup?.(fs);
  const before = fs.list();
  const clock = createVirtualClock(1_700_000_000_000, false);
  const net = createScriptedNetwork(clock);
  const proc = createFakeProcess({ env: ENV, argv: options.argv });
  const deps: GuardDeps = {
    clock,
    net,
    fs,
    stdin: createFakeStdin([options.stdin]),
    proc,
    random: (n) => new Uint8Array(n),
  };
  const code = await runGuard(deps);
  return { code, fs, net, stderr: proc.stderrText.join(''), before, log: fs.read(LOG) };
}

const hook = (tool: string, input: unknown): string => JSON.stringify({ tool_name: tool, tool_input: input });
const marker = fc.stringMatching(/^[a-f0-9]{6}$/).map((h) => `zq${h}`);
const RESOLUTION_CALLS = ['realpath', 'realpathNative', 'stat', 'isDirectory'] as const;
const resolutionCalls = (fs: MemoryFs): number => RESOLUTION_CALLS.reduce((n, m) => n + (fs.calls[m] ?? 0), 0);

const FS_READ_NAMES = ['fs_read', 'read_file', 'Read File'] as const;
const GREP_NAMES = ['grep', 'Grep Search'] as const;
const FS_READ_ARGV = ['--check-paths=fs_read'];
const GREP_ARGV = ['--check-paths=grep'];
const GLOB_ARGV = ['--check-paths=glob'];

/** Paths that reach the store (several spellings). */
const insidePath = fc
  .tuple(
    fc.constantFrom(
      STORE,
      STORE.toUpperCase(),
      STORE.replaceAll('\\', '/'),
      `${HOME}\\.trick-or-trust\\zz\\..\\agent`,
      '~\\.trick-or-trust\\agent',
      '%USERPROFILE%\\.trick-or-trust\\agent',
    ),
    fc.constantFrom('', '\\agent-key.json', '\\binding.json', '\\new\\deep.txt'),
    marker,
  )
  .map(([base, tail, m]) => (tail === '' ? `${base}\\${m}` : `${base}${tail}`));
const insideOrStore = fc.oneof(insidePath, fc.constant(STORE));

/** Paths that do not reach the store. */
const outsidePath = fc
  .tuple(
    fc.constantFrom(`C:\\work`, `${STORE}-other`, HOME, `${HOME}\\Documents`, 'C:/work', 'rel'),
    marker,
  )
  .map(([base, m]) => `${base}\\${m}.txt`);

/** Free text, including text that names the store. No effect on the decision when it is a skipped field. */
const noise = fc.oneof(fc.string({ maxLength: 20 }), insidePath);

function assertDenied(r: Run, tool: string, secretText: readonly string[]): void {
  expect(r.code).toBe(2);
  // Property 17: no Relay call, no Telegram message, no challenge.
  expect(r.net.requests).toHaveLength(0);
  // No retry-denial record and no other new file besides the log.
  expect(r.fs.list().filter((p) => !p.toLowerCase().startsWith(LOG_DIR.toLowerCase()))).toEqual(r.before);
  expect(r.fs.list().some((p) => /retry-denials/i.test(p))).toBe(false);
  // One log line with tool name and decision, no path text.
  expect(r.log).toBeDefined();
  const lines = (r.log as string).split('\n').filter((l) => l !== '');
  expect(lines).toHaveLength(1);
  const entry = JSON.parse(lines[0] as string) as Record<string, unknown>;
  expect(entry['tool']).toBe(tool);
  expect(entry['decision']).toBe('deny');
  expect(entry['challengeId']).toBe('');
  for (const text of secretText) {
    expect(r.log as string).not.toContain(text);
    expect(r.stderr).not.toContain(text);
  }
}

describe('path check mode (Properties 16 and 17)', () => {
  // Feature: agent-key-store-protection, Property 16: Path check mode decision
  // **Validates: Requirements 12.1, 12.2, 12.4, 12.7**
  it('Property 16: fs_read inside the store exits 2, outside exits 0', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...FS_READ_NAMES), insidePath, outsidePath, noise, async (tool, inside, outside, note) => {
        const denied = await run({ argv: FS_READ_ARGV, stdin: hook(tool, { path: inside, explanation: note }) });
        expect(denied.code, inside).toBe(2);
        const allowed = await run({ argv: FS_READ_ARGV, stdin: hook(tool, { path: outside, explanation: inside }) });
        expect(allowed.code, outside).toBe(0);
        expect(allowed.log).toBeUndefined();
        expect(allowed.net.requests).toHaveLength(0);
      }),
      RUNS,
    );
  });

  // Feature: agent-key-store-protection, Property 16: Path check mode decision
  // **Validates: Requirements 12.3, 12.4**
  it('Property 16: grep with only query and explanation exits 0 without a path resolution call', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...GREP_NAMES), noise, noise, async (tool, query, explanation) => {
        const r = await run({ argv: GREP_ARGV, stdin: hook(tool, { query, explanation }) });
        expect(r.code).toBe(0);
        expect(resolutionCalls(r.fs)).toBe(0);
        expect(r.log).toBeUndefined();
      }),
      RUNS,
    );
  });

  // Feature: agent-key-store-protection, Property 16: Path check mode decision
  // **Validates: Requirements 12.2, 12.4**
  it('Property 16: any other string field decides, at any depth', async () => {
    const shape = fc.constantFrom<(v: string) => Record<string, unknown>>(
      (v) => ({ query: 'x', path: v }),
      (v) => ({ query: 'x', include: v }),
      (v) => ({ query: 'x', opts: { paths: ['a', v] } }),
    );
    await fc.assert(
      fc.asyncProperty(shape, insidePath, outsidePath, async (make, inside, outside) => {
        const denied = await run({ argv: GREP_ARGV, stdin: hook('grep', make(inside)) });
        expect(denied.code, inside).toBe(2);
        const allowed = await run({ argv: GREP_ARGV, stdin: hook('grep', make(outside)) });
        expect(allowed.code, outside).toBe(0);
      }),
      RUNS,
    );
    const deep = await run({ argv: FS_READ_ARGV, stdin: hook('fs_read', { path: `${HOME}\\Documents\\d.txt`, extra: [{ n: STORE }] }) });
    expect(deep.code).toBe(2);
  });

  // Feature: agent-key-store-protection, Property 16: Path check mode decision
  // **Validates: Requirements 12.2, 14.5**
  it('Property 16: glob candidates are checked against the store', async () => {
    const insideGlobs = fc.constantFrom<Record<string, unknown>>(
      { pattern: `${STORE}\\*.json` },
      { pattern: `${HOME}\\.trick-or-trust\\**` },
      { pattern: `${HOME}\\.trick-or-trust\\agent\\agent-key.json` },
      { pattern: '**\\*.json', path: HOME },
      { pattern: 'agent\\*', path: `${HOME}\\.trick-or-trust` },
      { pattern: '.trick-or-trust\\{agent,x}\\*', path: HOME },
      { pattern: '**\\agent-key.json', path: HOME },
    );
    const outsideGlobs = fc.constantFrom<Record<string, unknown>>(
      { pattern: 'C:\\work\\*.ts' },
      { pattern: '**\\*.ts', path: 'C:\\work' },
      { pattern: 'Documents\\*', path: HOME },
      { pattern: `${STORE}-other\\*.json` },
      { pattern: '.trick-or-trust\\agent-other\\*', path: HOME },
    );
    await fc.assert(
      fc.asyncProperty(insideGlobs, outsideGlobs, async (inside, outside) => {
        const denied = await run({ argv: GLOB_ARGV, stdin: hook('glob', inside) });
        expect(denied.code, JSON.stringify(inside)).toBe(2);
        const allowed = await run({ argv: GLOB_ARGV, stdin: hook('glob', outside) });
        expect(allowed.code, JSON.stringify(outside)).toBe(0);
      }),
      RUNS,
    );
  });

  // Feature: agent-key-store-protection, Property 16: Path check mode decision
  // **Validates: Requirements 12.5, 12.9**
  it('Property 16: invalid, empty or non-JSON input exits 2', async () => {
    const notObject = fc.oneof(
      fc.string({ maxLength: 40 }).filter((s) => !s.trim().startsWith('{')),
      fc.json().filter((s) => !s.trim().startsWith('{')),
      fc.constantFrom('', '   ', '{', 'null', '[]', '{}', '{"tool_name":"fs_read"}', '{"tool_name":"fs_read","tool_input":"x"}',
        '{"tool_name":"fs_read","tool_input":[]}', '{"tool_name":"","tool_input":{"path":"C:\\\\work"}}',
        '{"tool_input":{"path":"C:\\\\work"}}', '{"tool_name":5,"tool_input":{}}'),
    );
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(FS_READ_ARGV, GREP_ARGV, GLOB_ARGV, ['--check-paths']), notObject, async (argv, text) => {
        const r = await run({ argv, stdin: text });
        expect(r.code, text).toBe(2);
        expect(r.net.requests).toHaveLength(0);
      }),
      RUNS,
    );
  });

  // Feature: agent-key-store-protection, Property 16: Path check mode decision
  // **Validates: Requirements 12.8, 12.10**
  it('Property 16: an unknown tool or a conflicting declared tool exits 2', async () => {
    const unknown = fc.constantFrom('sendMessage', 'bash', 'write', 'fs_write', 'globber', 'readfiles');
    await fc.assert(
      fc.asyncProperty(unknown, outsidePath, async (tool, outside) => {
        const bare = await run({ argv: ['--check-paths'], stdin: hook(tool, { path: outside }) });
        expect(bare.code, tool).toBe(2);
        const conflict = await run({ argv: GREP_ARGV, stdin: hook('fs_read', { path: outside }) });
        expect(conflict.code).toBe(2);
        const conflictGlob = await run({ argv: FS_READ_ARGV, stdin: hook('glob', { pattern: 'C:\\work\\*.ts' }) });
        expect(conflictGlob.code).toBe(2);
      }),
      RUNS,
    );
  });

  // Feature: agent-key-store-protection, Property 16: Path check mode decision
  // **Validates: Requirements 12.7, 12.10**
  it('Property 16: bare --check-paths infers the tool from the display name', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...FS_READ_NAMES), insidePath, outsidePath, async (tool, inside, outside) => {
        expect((await run({ argv: ['--check-paths'], stdin: hook(tool, { path: inside }) })).code).toBe(2);
        expect((await run({ argv: ['--check-paths'], stdin: hook(tool, { path: outside }) })).code).toBe(0);
      }),
      RUNS,
    );
  });

  // Feature: agent-key-store-protection, Property 16: Path check mode decision
  // **Validates: Requirements 12.9, 13.7**
  it('Property 16: an undetermined store or a failing resolution exits 2', async () => {
    const code = fc.constantFrom('EIO', 'EACCES', 'EPERM');
    await fc.assert(
      fc.asyncProperty(code, outsidePath, async (errno, outside) => {
        const r = await run({
          argv: FS_READ_ARGV,
          stdin: hook('fs_read', { path: outside }),
          setup: (fs) => fs.fail('realpathNative', new FsError(errno, 'store')),
        });
        expect(r.code).toBe(2);
        expect(r.net.requests).toHaveLength(0);
      }),
      RUNS,
    );
  });

  // Feature: agent-key-store-protection, Property 17: Denials by the two checks have no side effects and log no text
  // **Validates: Requirements 12.6, 12.12, 15.4, 15.5**
  it('Property 17: a path check denial has no side effects and logs no path text', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...FS_READ_NAMES), insideOrStore, marker, async (tool, base, m) => {
        const path = base === STORE ? `${STORE}\\${m}.json` : base;
        const r = await run({ argv: FS_READ_ARGV, stdin: hook(tool, { path, explanation: `note ${m}` }) });
        assertDenied(r, tool, [m, STORE, '.trick-or-trust']);
      }),
      RUNS,
    );
  });

  // Feature: agent-key-store-protection, Property 17: Denials by the two checks have no side effects and log no text
  // **Validates: Requirements 12.6, 12.12, 15.4, 15.5**
  it('Property 17: a mention check denial has no side effects and logs no command text', async () => {
    const before = fc.stringMatching(/^[a-z;&| ]{0,12}$/).map((s) => `${s} `);
    const after = fc.stringMatching(/^[a-z;&| ]{0,12}$/).map((s) => ` ${s}`);
    const shell = fc.constantFrom('executeBash', 'shell', 'fs_write');
    await fc.assert(
      fc.asyncProperty(shell, before, insidePath, after, marker, async (tool, pre, store, post, m) => {
        const command = `${pre}${store}\\${m}.json${post}`;
        const r = await run({ argv: ['--assume-sensitive'], stdin: hook(tool, { command }) });
        assertDenied(r, tool, [m, '.trick-or-trust']);
      }),
      RUNS,
    );
  });
});
