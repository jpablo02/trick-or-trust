import { describe, expect, it } from 'vitest';
import { createMemoryFs } from '../testing/fs.js';
import { parseGuardArgs } from './args.js';
import { parseEnvFile } from './env-file.js';
import { loadGuardConfig } from './guard-config.js';
import { mergeConfigSources } from './merge.js';
import { loadEnvSources } from './sources.js';
import { resolveWorkspaceRoot } from './workspace.js';

const GOOD = {
  TTT_RELAY_ORIGIN: 'https://relay.example.com',
  TTT_WALLET_URL: 'https://wallet.example.com/app',
  TTT_TELEGRAM_BOT_TOKEN: 'tok-123',
  TTT_TELEGRAM_CHAT_ID: '42',
};

describe('parseGuardArgs', () => {
  it('accepts no args, the flag and --policy', () => {
    expect(parseGuardArgs([])).toEqual({ ok: true, value: { assumeSensitive: false } });
    expect(parseGuardArgs(['--assume-sensitive', '--policy', 'p.json'])).toEqual({
      ok: true,
      value: { assumeSensitive: true, policyPath: 'p.json' },
    });
  });
  it('rejects unknown arguments and a missing policy value', () => {
    for (const argv of [['--x'], ['foo'], ['--policy'], ['--policy', '--assume-sensitive'], ['--policy=a']]) {
      expect(parseGuardArgs(argv)).toEqual({ ok: false, error: { code: 'args_invalid' } });
    }
  });
});

describe('parseEnvFile', () => {
  it('parses pairs, comments, blanks, CRLF and quotes', () => {
    const r = parseEnvFile('# c\r\n\r\nA=1\r\nB= "x y" \r\nC=\'q\'\nD="a\'\nE=a=b\n');
    expect(r).toEqual({ ok: true, value: { A: '1', B: 'x y', C: 'q', D: '"a\'', E: 'a=b' } });
  });
  it('fails on a bad line without leaking it', () => {
    const r = parseEnvFile('A=1\nsecret-line-here\n');
    expect(r).toEqual({ ok: false, error: { code: 'env_file_invalid' } });
    expect(JSON.stringify(r)).not.toContain('secret');
  });
  it('rejects names starting with a digit and files above 64 KiB', () => {
    expect(parseEnvFile('1A=2').ok).toBe(false);
    expect(parseEnvFile(`A=${'x'.repeat(64 * 1024)}`).ok).toBe(false);
    expect(parseEnvFile(`A=${'x'.repeat(64 * 1024 - 2)}`).ok).toBe(true);
  });
});

describe('mergeConfigSources', () => {
  it('lets the process environment win and ignores TTT_GUARD_ENV_FILE from the file', () => {
    const merged = mergeConfigSources(
      { TTT_RELAY_ORIGIN: 'file', TTT_WALLET_URL: 'file', TTT_GUARD_ENV_FILE: 'x', OTHER: 'y' },
      (n) => (n === 'TTT_RELAY_ORIGIN' ? 'env' : undefined),
    );
    expect(merged).toEqual({ TTT_RELAY_ORIGIN: 'env', TTT_WALLET_URL: 'file' });
  });
});

describe('resolveWorkspaceRoot', () => {
  const base = { cwd: '/work', platform: 'posix' as const, isDirectory: async (p: string) => p === '/ok' };
  it('uses cwd when unset', async () => {
    expect(await resolveWorkspaceRoot({ ...base, value: undefined })).toEqual({ ok: true, value: '/work' });
  });
  it('accepts an existing absolute directory', async () => {
    expect(await resolveWorkspaceRoot({ ...base, value: '/ok' })).toEqual({ ok: true, value: '/ok' });
  });
  it('rejects relative, missing and non-directory values', async () => {
    for (const value of ['rel', '/nope']) {
      expect(await resolveWorkspaceRoot({ ...base, value })).toEqual({ ok: false, error: { code: 'workspace_invalid' } });
    }
  });
  it('knows win32 absolute paths', async () => {
    const r = await resolveWorkspaceRoot({ cwd: 'C:\\w', platform: 'win32', value: 'C:\\ok', isDirectory: async () => true });
    expect(r.ok).toBe(true);
    const bad = await resolveWorkspaceRoot({ cwd: 'C:\\w', platform: 'win32', value: '/ok', isDirectory: async () => true });
    expect(bad.ok).toBe(false);
  });
});

describe('loadEnvSources', () => {
  it('missing default file means environment alone (posix and win32)', async () => {
    for (const platform of ['posix', 'win32'] as const) {
      const fs = createMemoryFs({ platform });
      expect(await loadEnvSources({ fs, env: () => undefined })).toEqual({ ok: true, value: { fileValues: {}, secrets: [] } });
    }
  });
  it('reads the default posix path and collects secrets', async () => {
    const fs = createMemoryFs();
    fs.seedFile('/home/tester/.trick-or-trust/guard.env', 'TTT_TELEGRAM_BOT_TOKEN=abc\nX=\n');
    const r = await loadEnvSources({ fs, env: () => undefined });
    expect(r).toEqual({ ok: true, value: { fileValues: { TTT_TELEGRAM_BOT_TOKEN: 'abc', X: '' }, secrets: ['abc'] } });
  });
  it('collects only the token and chat id as secrets, not other values', async () => {
    const fs = createMemoryFs();
    fs.seedFile('/home/tester/.trick-or-trust/guard.env', 'TTT_GUARD_DEV=1\nTTT_TELEGRAM_BOT_TOKEN=123:ABC\nTTT_TELEGRAM_CHAT_ID=424242\nTTT_RELAY_ORIGIN=https://r.example\n');
    const r = await loadEnvSources({ fs, env: () => undefined });
    expect(r.ok && r.value.secrets).toEqual(['123:ABC', '424242']);
  });
  it('reads the default win32 path', async () => {
    const fs = createMemoryFs({ platform: 'win32' });
    fs.seedFile('C:\\Users\\tester\\.trick-or-trust\\guard.env', 'A=b');
    const r = await loadEnvSources({ fs, env: () => undefined });
    expect(r.ok && r.value.fileValues).toEqual({ A: 'b' });
  });
  it('uses TTT_GUARD_ENV_FILE', async () => {
    const fs = createMemoryFs();
    fs.seedFile('/etc/g.env', 'A=b');
    const r = await loadEnvSources({ fs, env: (n) => (n === 'TTT_GUARD_ENV_FILE' ? '/etc/g.env' : undefined) });
    expect(r.ok && r.value.fileValues).toEqual({ A: 'b' });
  });
  it('refuses a file under a directory with .git, even in a parent', async () => {
    const fs = createMemoryFs();
    fs.seedDir('/repo/.git');
    fs.seedFile('/repo/deep/er/g.env', 'A=b');
    const r = await loadEnvSources({ fs, env: (n) => (n === 'TTT_GUARD_ENV_FILE' ? '/repo/deep/er/g.env' : undefined) });
    expect(r).toEqual({ ok: false, error: { code: 'env_file_in_repo' } });
    expect(fs.calls['readFile']).toBeUndefined();
  });
  it('refuses a missing file inside a repo too', async () => {
    const fs = createMemoryFs();
    fs.seedFile('/repo/.git', 'gitdir: x');
    const r = await loadEnvSources({ fs, env: (n) => (n === 'TTT_GUARD_ENV_FILE' ? '/repo/g.env' : undefined) });
    expect(r).toEqual({ ok: false, error: { code: 'env_file_in_repo' } });
  });
  it('maps unreadable files and bad lines to env_file_invalid', async () => {
    const fs = createMemoryFs();
    fs.seedFile('/home/tester/.trick-or-trust/guard.env', 'bad line');
    expect(await loadEnvSources({ fs, env: () => undefined })).toEqual({ ok: false, error: { code: 'env_file_invalid' } });
    const fs2 = createMemoryFs();
    fs2.seedFile('/home/tester/.trick-or-trust/guard.env', 'A=b');
    fs2.fail('readFile');
    expect(await loadEnvSources({ fs: fs2, env: () => undefined })).toEqual({ ok: false, error: { code: 'env_file_invalid' } });
  });
});

describe('loadGuardConfig', () => {
  it('accepts a complete config with optional variables', () => {
    const r = loadGuardConfig({ ...GOOD, TTT_AGENT_STORE: '/s', TTT_GUARD_LOG: '/l', TTT_GUARD_POLICY: '/p' }, '/ws');
    expect(r).toEqual({
      ok: true,
      value: {
        relayOrigin: 'https://relay.example.com',
        walletUrl: 'https://wallet.example.com/app',
        telegramBotToken: 'tok-123',
        telegramChatId: '42',
        dev: false,
        retryCooldownSeconds: 600,
        denialBurst: 3,
        agentStore: '/s',
        logPath: '/l',
        policyPath: '/p',
        workspaceRoot: '/ws',
      },
    });
  });
  it('reports every missing variable once', () => {
    const r = loadGuardConfig({});
    expect(r).toEqual({
      ok: false,
      error: {
        code: 'config_missing',
        names: ['TTT_RELAY_ORIGIN', 'TTT_WALLET_URL', 'TTT_TELEGRAM_BOT_TOKEN', 'TTT_TELEGRAM_CHAT_ID'],
      },
    });
  });
  it('reports invalid values by name only', () => {
    const r = loadGuardConfig({ ...GOOD, TTT_TELEGRAM_CHAT_ID: 'abc', TTT_WALLET_URL: 'nope' });
    expect(r).toEqual({ ok: false, error: { code: 'config_invalid', names: ['TTT_WALLET_URL', 'TTT_TELEGRAM_CHAT_ID'] } });
  });
  it('requires https for the relay; http://localhost only with TTT_GUARD_DEV=1', () => {
    const http = { ...GOOD, TTT_RELAY_ORIGIN: 'http://localhost:8787' };
    expect(loadGuardConfig(http)).toEqual({
      ok: false,
      error: { code: 'relay_origin_insecure', names: ['TTT_RELAY_ORIGIN'] },
    });
    const dev = loadGuardConfig({ ...http, TTT_GUARD_DEV: '1' });
    expect(dev.ok && dev.value.relayOrigin).toBe('http://localhost:8787');
    expect(loadGuardConfig({ ...GOOD, TTT_RELAY_ORIGIN: 'http://example.com', TTT_GUARD_DEV: '1' }).ok).toBe(false);
  });
  it('defaults the cooldown to 600 and the burst to 3, also when empty', () => {
    for (const extra of [{}, { TTT_GUARD_RETRY_COOLDOWN: '', TTT_GUARD_DENIAL_BURST: '' }]) {
      const r = loadGuardConfig({ ...GOOD, ...extra });
      expect(r.ok && [r.value.retryCooldownSeconds, r.value.denialBurst]).toEqual([600, 3]);
    }
  });
  it('accepts valid cooldown and burst values, including the bounds', () => {
    for (const [cooldown, burst] of [['1', '1'], ['86400', '20'], ['300', '5']]) {
      const r = loadGuardConfig({ ...GOOD, TTT_GUARD_RETRY_COOLDOWN: cooldown!, TTT_GUARD_DENIAL_BURST: burst! });
      expect(r.ok && [r.value.retryCooldownSeconds, r.value.denialBurst]).toEqual([Number(cooldown), Number(burst)]);
    }
  });
  it('rejects invalid cooldown values naming the variable', () => {
    for (const v of ['0', '-1', '1.5', 'abc', '86401', '1000000', ' 5']) {
      expect(loadGuardConfig({ ...GOOD, TTT_GUARD_RETRY_COOLDOWN: v })).toEqual({
        ok: false,
        error: { code: 'config_invalid', names: ['TTT_GUARD_RETRY_COOLDOWN'] },
      });
    }
  });
  it('rejects invalid burst values naming the variable', () => {
    for (const v of ['0', '21', '-1', '1.5', 'abc', '3 ', '100']) {
      expect(loadGuardConfig({ ...GOOD, TTT_GUARD_DENIAL_BURST: v })).toEqual({
        ok: false,
        error: { code: 'config_invalid', names: ['TTT_GUARD_DENIAL_BURST'] },
      });
    }
  });
  it('reads both variables from the env file', async () => {
    const fs = createMemoryFs();
    fs.seedFile('/home/tester/.trick-or-trust/guard.env', 'TTT_GUARD_RETRY_COOLDOWN=120\nTTT_GUARD_DENIAL_BURST=7\n');
    const sources = await loadEnvSources({ fs, env: () => undefined });
    expect(sources.ok).toBe(true);
    if (!sources.ok) return;
    const merged = mergeConfigSources(sources.value.fileValues, () => undefined);
    const r = loadGuardConfig({ ...GOOD, ...merged });
    expect(r.ok && [r.value.retryCooldownSeconds, r.value.denialBurst]).toEqual([120, 7]);
  });
  it('rejects an oversize agent store path', () => {
    const r = loadGuardConfig({ ...GOOD, TTT_AGENT_STORE: 'x'.repeat(4097) });
    expect(r).toEqual({ ok: false, error: { code: 'config_invalid', names: ['TTT_AGENT_STORE'] } });
  });
});
