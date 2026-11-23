import { describe, expect, it } from 'vitest';
import { resolveWorkspaceRoot } from '../config/workspace.js';
import { parseEnvFile } from '../config/env-file.js';
import { loadEnvSources } from '../config/sources.js';
import { DEFAULT_POLICY, MAX_POLICY_BYTES, loadPolicy, serializePolicy, type PolicyFs } from '../policy/index.js';
import { createMemoryFs } from '../testing/fs.js';
import { nextPollAction } from './poll.js';
import { buildPurpose } from './purpose.js';

// Gap-filling unit tests for the Guard core (task 7.20).
// Requirements 9.1, 9.2, 9.3, 9.8, 11.1, 11.6, 13.8-13.11, 13.13, 13.14.

function memFs(files: Record<string, string>): PolicyFs {
  return {
    exists: async (p) => p in files,
    stat: async (p) => (p in files ? { size: Buffer.byteLength(files[p]!), mtimeMs: 0, mode: 0o600 } : undefined),
    readFile: async (p) => files[p]!,
  };
}

describe('policy loading gaps', () => {
  const custom = serializePolicy({ ...DEFAULT_POLICY, readOnlyTools: ['onlyThis'] });

  it('a missing --policy file means default, even when the environment names a valid file', async () => {
    const r = await loadPolicy({
      policyArg: '/missing.json',
      env: () => '/env.json',
      fs: memFs({ '/env.json': custom }),
    });
    expect(r).toEqual({ ok: true, value: DEFAULT_POLICY });
  });

  it('a file of 1 MB minus one byte loads', async () => {
    const pad = custom + ' '.repeat(MAX_POLICY_BYTES - 1 - Buffer.byteLength(custom));
    const r = await loadPolicy({ policyArg: '/p', env: () => undefined, fs: memFs({ '/p': pad }) });
    expect(r.ok).toBe(true);
  });
});

describe('env file gaps', () => {
  it('keeps an empty quoted value and strips only one pair of quotes', () => {
    expect(parseEnvFile('A=""\nB=""x""\n')).toEqual({ ok: true, value: { A: '', B: '"x"' } });
  });

  it('refuses a win32 env file when a parent directory has .git', async () => {
    const fs = createMemoryFs({ platform: 'win32' });
    fs.seedDir('C:\\repo\\.git');
    fs.seedFile('C:\\repo\\sub\\guard.env', 'A=b');
    const r = await loadEnvSources({
      fs,
      env: (n) => (n === 'TTT_GUARD_ENV_FILE' ? 'C:\\repo\\sub\\guard.env' : undefined),
    });
    expect(r).toEqual({ ok: false, error: { code: 'env_file_in_repo' } });
  });

  it('TTT_GUARD_ENV_FILE beats the default path on win32', async () => {
    const fs = createMemoryFs({ platform: 'win32', drives: ['C', 'D'] });
    fs.seedFile('C:\\Users\\tester\\.trick-or-trust\\guard.env', 'A=default');
    fs.seedFile('D:\\cfg\\g.env', 'A=custom');
    const r = await loadEnvSources({ fs, env: (n) => (n === 'TTT_GUARD_ENV_FILE' ? 'D:\\cfg\\g.env' : undefined) });
    expect(r.ok && r.value.fileValues).toEqual({ A: 'custom' });
  });
});

describe('workspace root gaps', () => {
  const base = { cwd: '/work', platform: 'posix' as const, isDirectory: async (p: string) => p === '/ok' };

  it('an empty value is workspace_invalid, not unset', async () => {
    expect(await resolveWorkspaceRoot({ ...base, value: '' })).toEqual({ ok: false, error: { code: 'workspace_invalid' } });
  });

  it('a failing directory check is denied', async () => {
    const r = await resolveWorkspaceRoot({
      ...base,
      value: '/ok',
      isDirectory: async () => {
        throw new Error('io');
      },
    });
    expect(r).toEqual({ ok: false, error: { code: 'workspace_invalid' } });
  });
});

describe('poll and purpose gaps', () => {
  it('a 204 right after an error window repolls at once with the window cleared', () => {
    expect(nextPollAction({ kind: 'http', status: 204 }, { errorSince: 1 }, 5_000)).toEqual({
      action: 'again',
      errorWindow: { errorSince: undefined },
    });
  });

  it('shortens a long target to exactly 256 characters with head, marker and tail', () => {
    const text = buildPurpose('Bash', 'z'.repeat(500));
    expect(text).toHaveLength(256);
    expect(text.startsWith('Bash: z')).toBe(true);
    expect(text).toContain(' … ');
    expect(text.endsWith('z')).toBe(true);
  });
});
