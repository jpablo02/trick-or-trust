import { describe, expect, it } from 'vitest';
import type { Fs } from '../deps.js';
import { DEFAULT_POLICY } from '../policy/index.js';
import { classify } from './classify.js';
import type { HookInput } from './hook-input.js';
import { canonicalize, resolvePaths } from './resolve.js';

/** Fake file system: `real` maps an existing path to its canonical form. */
function fakeFs(
  real: Record<string, string>,
  platform: 'posix' | 'win32' = 'posix',
  cwd = '/work/app',
): Pick<Fs, 'realpath' | 'cwd' | 'platform'> & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    platform: () => platform,
    cwd: () => cwd,
    realpath: (p) => {
      calls.push(p);
      const hit = real[p];
      return hit === undefined ? Promise.reject(new Error('ENOENT')) : Promise.resolve(hit);
    },
  };
}

const hook = (toolName: string, toolInput: Record<string, unknown>): HookInput => ({
  toolName,
  toolInput,
});

describe('canonicalize', () => {
  it('uses realpath for an existing path', async () => {
    const fs = fakeFs({ '/work/app/link': '/elsewhere/target' });
    expect(await canonicalize(fs, '/work/app/link')).toBe('/elsewhere/target');
  });

  it('falls back to the nearest existing ancestor and appends the rest', async () => {
    const fs = fakeFs({ '/work/app': '/real/app' });
    expect(await canonicalize(fs, '/work/app/new/dir/f.ts')).toBe('/real/app/new/dir/f.ts');
  });

  it('normalizes dot segments that sit below a missing ancestor', async () => {
    const fs = fakeFs({ '/work/app': '/work/app' });
    expect(await canonicalize(fs, '/work/app/a/../../../x')).toBe('/x');
  });

  it('returns undefined when nothing exists, or the path is empty, relative or has a NUL', async () => {
    const fs = fakeFs({});
    expect(await canonicalize(fs, '/nothing/here')).toBeUndefined();
    expect(await canonicalize(fs, '')).toBeUndefined();
    expect(await canonicalize(fs, 'rel/path')).toBeUndefined();
    expect(await canonicalize(fakeFs({ '/a': '/a' }), '/a/b\0c')).toBeUndefined();
  });

  it('works with win32 paths', async () => {
    const fs = fakeFs({ 'C:\\Work': 'C:\\Work' }, 'win32');
    expect(await canonicalize(fs, 'C:\\Work\\new\\f.txt')).toBe('C:\\Work\\new\\f.txt');
  });
});

describe('resolvePaths', () => {
  it('does not touch the file system for read-only and unlisted tools', async () => {
    const fs = fakeFs({});
    const r1 = await resolvePaths(fs, hook('readFile', { path: '/etc/x' }), DEFAULT_POLICY, {
      kind: 'cwd',
    });
    const r2 = await resolvePaths(fs, hook('other', {}), DEFAULT_POLICY, { kind: 'cwd' });
    expect(fs.calls).toEqual([]);
    expect(r1.workspace).toBeUndefined();
    expect(r2.paths.size).toBe(0);
  });

  it('resolves the workspace from cwd and relative paths against it', async () => {
    const fs = fakeFs({ '/work/app': '/real/app', '/real/app': '/real/app' });
    const h = hook('fsWrite', { path: 'src/a.ts' });
    const r = await resolvePaths(fs, h, DEFAULT_POLICY, { kind: 'cwd' });
    expect(r.workspace).toBe('/real/app');
    expect(r.paths.get('src/a.ts')).toBe('/real/app/src/a.ts');
    expect(classify(h, DEFAULT_POLICY, r)).toBe('not_sensitive');
  });

  it('uses a configured workspace root', async () => {
    const fs = fakeFs({ '/cfg': '/cfg' });
    const r = await resolvePaths(fs, hook('fsWrite', { path: 'a' }), DEFAULT_POLICY, {
      kind: 'configured',
      path: '/cfg',
    });
    expect(r.workspace).toBe('/cfg');
  });

  it('a symlink that leaves the workspace makes the write sensitive', async () => {
    const fs = fakeFs({ '/work/app': '/work/app', '/work/app/link': '/etc' });
    const h = hook('fsWrite', { path: 'link/passwd' });
    const r = await resolvePaths(fs, h, DEFAULT_POLICY, { kind: 'cwd' });
    expect(r.paths.get('link/passwd')).toBe('/etc/passwd');
    expect(classify(h, DEFAULT_POLICY, r)).toBe('sensitive');
  });

  it('a .. escape makes the write sensitive', async () => {
    const fs = fakeFs({ '/work/app': '/work/app' });
    const h = hook('fsWrite', { path: '../other/x' });
    const r = await resolvePaths(fs, h, DEFAULT_POLICY, { kind: 'cwd' });
    expect(classify(h, DEFAULT_POLICY, r)).toBe('sensitive');
  });

  it('an unresolvable workspace marks relative paths unresolved and the call sensitive', async () => {
    const fs = fakeFs({});
    const h = hook('fsWrite', { path: 'a' });
    const r = await resolvePaths(fs, h, DEFAULT_POLICY, { kind: 'cwd' });
    expect(r.workspace).toBeUndefined();
    expect(r.paths.get('a')).toBeUndefined();
    expect(classify(h, DEFAULT_POLICY, r)).toBe('sensitive');
    const r2 = await resolvePaths(fs, h, DEFAULT_POLICY, { kind: 'unresolved' });
    expect(classify(h, DEFAULT_POLICY, r2)).toBe('sensitive');
  });

  it('resolves absolute shell arguments for shell tools', async () => {
    const fs = fakeFs({ '/work/app': '/work/app', '/work/app/a.txt': '/work/app/a.txt' });
    const h = hook('bash', { command: 'cat /work/app/a.txt' });
    const r = await resolvePaths(fs, h, DEFAULT_POLICY, { kind: 'cwd' });
    expect(classify(h, DEFAULT_POLICY, r)).toBe('not_sensitive');
  });

  it('classifies win32 writes whose canonical form differs in case as inside', async () => {
    const fs = fakeFs({ 'C:\\Work\\App': 'C:\\Work\\App', 'c:\\x\\a.ts': 'C:\\WORK\\APP\\a.ts' }, 'win32', 'C:\\Work\\App');
    const h = hook('fsWrite', { path: 'c:\\x\\a.ts' });
    const r = await resolvePaths(fs, h, DEFAULT_POLICY, { kind: 'cwd' });
    expect(classify(h, DEFAULT_POLICY, r)).toBe('not_sensitive');
  });
});
