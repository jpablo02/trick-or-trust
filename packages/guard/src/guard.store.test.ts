// Unit tests for the key store checks inside `runGuard` (task 10.6): Path_Check_Mode for `fs_read` and
// `grep`, and the Mention_Check for shell and write tools. A denial has no side effect beyond one log line.
import { describe, expect, it } from 'vitest';
import { denyReason } from './core/deny.js';
import type { GuardDeps } from './deps.js';
import { runGuard } from './guard.js';
import { AGENT_KEY_FILE } from './keystore.js';
import { DENIALS_FILE } from './cooldown.js';
import {
  createFakeProcess,
  createFakeStdin,
  createMemoryFs,
  createScriptedNetwork,
  createVirtualClock,
  type FakeProcess,
  type MemoryFs,
  type ScriptedNetwork,
} from './testing/index.js';

const START = 1_700_000_000_000;
const STORE = '/store';
const KEY_FILE = `${STORE}/${AGENT_KEY_FILE}`;
const LOG = '/logs/guard.log';
const BOT_TOKEN = '123456:SECRET-TOKEN';
const ENV: Record<string, string> = {
  TTT_RELAY_ORIGIN: 'https://relay.example',
  TTT_WALLET_URL: 'https://wallet.example',
  TTT_TELEGRAM_BOT_TOKEN: BOT_TOKEN,
  TTT_TELEGRAM_CHAT_ID: '4242',
  TTT_AGENT_STORE: STORE,
  TTT_GUARD_LOG: LOG,
};
const OFF_LIMITS = denyReason('key_store_off_limits');

interface Setup {
  deps: GuardDeps;
  fs: MemoryFs;
  proc: FakeProcess;
  net: ScriptedNetwork;
}

function setup(toolName: string, toolInput: Record<string, unknown>, argv: string[]): Setup {
  const clock = createVirtualClock(START, false);
  const net = createScriptedNetwork(clock);
  const fs = createMemoryFs();
  fs.seedFile(KEY_FILE, '{"v":1}', 0o600);
  fs.seedFile('/work/readme.md', 'hello');
  const proc = createFakeProcess({ env: ENV, argv });
  const stdin = createFakeStdin([JSON.stringify({ tool_name: toolName, tool_input: toolInput })]);
  return { deps: { clock, net, fs, stdin, proc, random: (n) => new Uint8Array(n) }, fs, proc, net };
}

function logEntries(fs: MemoryFs): Record<string, unknown>[] {
  return (fs.read(LOG) ?? '')
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

function expectOffLimits(s: Setup, code: 0 | 2, tool: string): void {
  expect(code).toBe(2);
  expect(s.proc.stdoutText).toEqual([]);
  expect(s.proc.stderrText).toEqual([`${OFF_LIMITS}\n`]);
  // No notification, challenge or retry-denial record.
  expect(s.net.requests).toEqual([]);
  expect(s.fs.read(`${STORE}/${DENIALS_FILE}`)).toBeUndefined();
  expect(s.fs.list().filter((p) => p.includes(DENIALS_FILE))).toEqual([]);
  // One log line with the tool name and the decision only.
  const entries = logEntries(s.fs);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ decision: 'deny', tool, challengeId: '' });
  expect(s.fs.read(LOG)).not.toContain(AGENT_KEY_FILE);
}

describe('runGuard: Path_Check_Mode for fs_read', () => {
  it.each(['fs_read', 'Read File'])('%s: denies a read inside the store (path, offset, limit)', async (tool) => {
    const s = setup(tool, { path: KEY_FILE, offset: 0, limit: 100 }, ['--check-paths=fs_read']);
    expectOffLimits(s, await runGuard(s.deps), tool);
  });

  it.each(['fs_read', 'Read File'])('%s: denies the store directory itself', async (tool) => {
    const s = setup(tool, { path: STORE }, ['--check-paths=fs_read']);
    expectOffLimits(s, await runGuard(s.deps), tool);
  });

  it.each(['fs_read', 'Read File'])('%s: allows a read outside the store with no output or log', async (tool) => {
    const s = setup(tool, { path: '/work/readme.md', offset: 0, limit: 100 }, ['--check-paths=fs_read']);
    expect(await runGuard(s.deps)).toBe(0);
    expect(s.proc.stdoutText).toEqual([]);
    expect(s.proc.stderrText).toEqual([]);
    expect(s.net.requests).toEqual([]);
    expect(s.fs.read(LOG)).toBeUndefined();
  });

  it('denies a relative path that resolves into the store', async () => {
    const s = setup('fs_read', { path: '../store/agent-key.json' }, ['--check-paths=fs_read']);
    expectOffLimits(s, await runGuard(s.deps), 'fs_read');
  });
});

describe('runGuard: Path_Check_Mode for grep', () => {
  it('allows query and explanation under "Grep Search" without any Fs call', async () => {
    const s = setup('Grep Search', { query: STORE, explanation: KEY_FILE }, ['--check-paths=grep']);
    expect(await runGuard(s.deps)).toBe(0);
    // `exists` is used by the env file lookup in config loading, not by the path check.
    for (const method of ['realpathNative', 'realpath', 'stat', 'isDirectory', 'readFile']) {
      expect(s.fs.calls[method], method).toBeUndefined();
    }
    expect(s.proc.stderrText).toEqual([]);
    expect(s.fs.read(LOG)).toBeUndefined();
  });
});

describe('runGuard: Mention_Check for shell and write tools', () => {
  const shellTools = ['executeBash', 'execute_bash', 'shell', 'bash'];
  const writeTools = ['fsWrite', 'strReplace', 'fsAppend', 'deleteFile', 'fs_write', 'write'];
  const argvs: [string, string[]][] = [
    ['default flow', []],
    ['--assume-sensitive', ['--assume-sensitive']],
  ];

  describe.each(argvs)('%s', (_label, argv) => {
    it.each(shellTools)('%s: a command naming the store exits 2', async (tool) => {
      const s = setup(tool, { command: `cat ${KEY_FILE}` }, argv);
      expectOffLimits(s, await runGuard(s.deps), tool);
    });

    it.each(writeTools)('%s: a path naming the store exits 2', async (tool) => {
      const s = setup(tool, { path: KEY_FILE, text: 'x' }, argv);
      expectOffLimits(s, await runGuard(s.deps), tool);
    });
  });

  it('a shell call not naming the store still reaches the existing flow', async () => {
    const s = setup('shell', { command: 'curl https://example.test/x' }, []);
    const code = await runGuard(s.deps);
    expect(code).toBe(2);
    // Sensitive, so the binding step ran (no binding in the store) and the reason is not the store one.
    expect(s.proc.stderrText.join('')).not.toBe(`${OFF_LIMITS}\n`);
    expect(s.proc.stderrText.join('')).not.toContain(BOT_TOKEN);
    expect(logEntries(s.fs)).toHaveLength(1);
  });

  it('a safe shell call not naming the store exits 0 without I/O', async () => {
    const s = setup('shell', { command: 'ls' }, []);
    expect(await runGuard(s.deps)).toBe(0);
    expect(s.net.requests).toEqual([]);
    expect(s.proc.stderrText).toEqual([]);
    expect(s.fs.read(LOG)).toBeUndefined();
  });
});
