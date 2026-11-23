import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CREW_MATCHERS } from '@trick-or-trust/guard/hooks-check';
import { hooksChecks } from './checks/hooks.js';
import { validateGuardHooks } from './hooks.js';
import { HOME, ROOT, makeCtx } from './testing/checks.js';

// Requirements 9.1 to 9.9, 15.6.

type Hook = Record<string, unknown>;
type HooksFile = { hooks: Hook[] };

const here = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE = path.resolve(here, '..', '..', '..', 'packages', 'guard', 'hooks', 'crew-hooks.json');

const GUARD_ROOT_FIX =
  'Set GUARD_ROOT to this checkout and write hooks.json again (docs/local-e2e.md, step 12a, GUARD_ROOT), with Crew quit.';

const ROOT_SLASH = 'C:/repo';
const guardJs = (root: string) => `${root}/packages/guard/dist/bin/guard.js`;
const hooksPath = path.win32.join(HOME, '.kiro/crew/hooks.json');

/** The shipped Crew hooks file (the one the guard package validates), rendered for ROOT. */
function shipped(root = ROOT_SLASH): HooksFile {
  return JSON.parse(readFileSync(TEMPLATE, 'utf8').replaceAll('{{GUARD_ROOT}}', root)) as HooksFile;
}

function byId(id: string) {
  const c = hooksChecks.find((x) => x.id === id);
  if (!c) throw new Error(id);
  return c;
}

function setup(text: string, withGuardJs = true) {
  const files: Record<string, string> = { [hooksPath]: text };
  if (withGuardJs) files[guardJs(ROOT_SLASH)] = '// guard';
  return makeCtx({ files }).ctx;
}

const find = (f: HooksFile, matcher: string): Hook => {
  const h = f.hooks.find((x) => x['matcher'] === matcher);
  if (!h) throw new Error(matcher);
  return h;
};

const opts = { checkout: ROOT, platform: 'win32' as NodeJS.Platform };

describe('hooks validator', () => {
  it('uses the exact shape of the shipped Crew hooks file with the six canonical matchers', () => {
    const f = shipped();
    expect(f.hooks.map((h) => h['matcher'])).toEqual([...CREW_MATCHERS]);
    expect(Object.keys(f.hooks[0] as Hook).sort()).toEqual(['command', 'enabled', 'event', 'id', 'matcher', 'name', 'timeout']);
    const r = validateGuardHooks(f, opts);
    expect(r.fileValid).toBe(true);
    expect([r.missing, r.duplicated, r.extra, r.disabled, r.badFlags, r.foreignPaths]).toEqual([[], [], [], [], [], []]);
    expect(r.guardPaths).toHaveLength(6);
  });

  it('accepts a backslash checkout spelled with different drive-letter case on win32', () => {
    const r = validateGuardHooks(shipped('c:/repo'), { checkout: 'C:\\repo\\', platform: 'win32' });
    expect(r.foreignPaths).toEqual([]);
  });

  it('reports a duplicated matcher', () => {
    const f = shipped();
    f.hooks.push({ ...find(f, 'grep'), id: 'dup' });
    const r = validateGuardHooks(f, opts);
    expect(r.duplicated).toEqual(['grep']);
    expect(r.missing).toEqual([]);
  });

  it('reports a missing matcher', () => {
    const f = shipped();
    f.hooks = f.hooks.filter((h) => h['matcher'] !== 'glob');
    expect(validateGuardHooks(f, opts).missing).toEqual(['glob']);
  });

  it('reports an extra Guard hook but ignores unrelated hooks', () => {
    const f = shipped();
    f.hooks.push({ id: 'x', event: 'PreToolUse', matcher: 'web_search', command: `node "${guardJs(ROOT_SLASH)}" --assume-sensitive`, enabled: true });
    f.hooks.push({ id: 'y', event: 'PreToolUse', matcher: 'other', command: 'echo hi', enabled: true });
    expect(validateGuardHooks(f, opts).extra).toEqual(['web_search']);
  });

  it('reports a disabled hook', () => {
    const f = shipped();
    find(f, 'fs_write')['enabled'] = false;
    expect(validateGuardHooks(f, opts).disabled).toEqual(['fs_write']);
  });

  it('reports a wrong flag', () => {
    const f = shipped();
    find(f, 'fs_read')['command'] = `node "${guardJs(ROOT_SLASH)}" --assume-sensitive`;
    find(f, 'execute_bash')['command'] = `node "${guardJs(ROOT_SLASH)}" --check-paths=execute_bash`;
    expect(validateGuardHooks(f, opts).badFlags.slice().sort()).toEqual(['execute_bash', 'fs_read']);
  });

  it('reports a guard.js of another checkout', () => {
    const f = shipped('D:/other');
    expect(validateGuardHooks(f, opts).foreignPaths).toEqual([...CREW_MATCHERS]);
  });

  it('marks non-object and hook-less JSON as an invalid file', () => {
    for (const j of [null, 3, 'x', [], {}, { hooks: 'no' }]) {
      expect(validateGuardHooks(j, opts).fileValid).toBe(false);
    }
  });
});

describe('hooks checks on fake ports', () => {
  it('all pass for the shipped shape with guard.js present', async () => {
    const ctx = setup(JSON.stringify(shipped()));
    for (const id of ['hooks.file', 'hooks.set', 'hooks.extra', 'hooks.enabled', 'hooks.flags', 'hooks.path']) {
      expect((await byId(id).run(ctx)).status, id).toBe('ok');
    }
  });

  it('invalid JSON fails hooks.file and blocks the others with the fix-file-first text', async () => {
    const ctx = setup('{nope');
    const file = await byId('hooks.file').run(ctx);
    expect(file.status).toBe('fail');
    expect(file.fix).toBe('Write ~/.kiro/crew/hooks.json as shown in docs/local-e2e.md, step 12a, with Crew quit.');
    for (const id of ['hooks.set', 'hooks.extra', 'hooks.enabled', 'hooks.flags', 'hooks.path']) {
      expect((await byId(id).run(ctx)).status, id).toBe('fail');
    }
  });

  it('a missing file fails hooks.file', async () => {
    const ctx = makeCtx({ files: {} }).ctx;
    expect((await byId('hooks.file').run(ctx)).status).toBe('fail');
  });

  it('a duplicate matcher fails hooks.set naming it', async () => {
    const f = shipped();
    f.hooks.push({ ...find(f, 'grep'), id: 'dup' });
    const r = await byId('hooks.set').run(setup(JSON.stringify(f)));
    expect(r.status).toBe('fail');
    expect(r.detail).toBe('Duplicated Guard hooks: grep');
  });

  it('a missing matcher name appears in the output', async () => {
    const f = shipped();
    f.hooks = f.hooks.filter((h) => h['matcher'] !== 'fs_read' && h['matcher'] !== '*trick-or-trust*');
    const r = await byId('hooks.set').run(setup(JSON.stringify(f)));
    expect(r.status).toBe('fail');
    expect(r.detail).toContain('fs_read');
    expect(r.detail).toContain('*trick-or-trust*');
  });

  it('an extra Guard hook fails hooks.extra', async () => {
    const f = shipped();
    f.hooks.push({ id: 'x', event: 'PreToolUse', matcher: 'web_search', command: 'node guard.js', enabled: true });
    const r = await byId('hooks.extra').run(setup(JSON.stringify(f)));
    expect(r.status).toBe('fail');
    expect(r.detail).toContain('web_search');
  });

  it('a disabled hook fails hooks.enabled', async () => {
    const f = shipped();
    find(f, 'glob')['enabled'] = false;
    const r = await byId('hooks.enabled').run(setup(JSON.stringify(f)));
    expect(r.status).toBe('fail');
    expect(r.detail).toBe('Disabled Guard hooks: glob');
  });

  it('a wrong flag fails hooks.flags', async () => {
    const f = shipped();
    find(f, 'grep')['command'] = `node "${guardJs(ROOT_SLASH)}" --assume-sensitive`;
    const r = await byId('hooks.flags').run(setup(JSON.stringify(f)));
    expect(r.status).toBe('fail');
    expect(r.detail).toContain('grep');
  });

  it('a guard.js of another checkout fails hooks.path with the guardRoot fix', async () => {
    const r = await byId('hooks.path').run(setup(JSON.stringify(shipped('D:/other'))));
    expect(r.status).toBe('fail');
    expect(r.detail).toContain('Guard hooks that point to another checkout');
    expect(r.fix).toBe(GUARD_ROOT_FIX);
    expect(`${r.detail}${r.fix}`).not.toContain('D:/other');
  });

  it('a missing guard.js file fails hooks.path with the guardRoot fix', async () => {
    const r = await byId('hooks.path').run(setup(JSON.stringify(shipped()), false));
    expect(r.status).toBe('fail');
    expect(r.detail).toContain('Guard hooks that point to a missing file');
    expect(r.fix).toBe(GUARD_ROOT_FIX);
  });
});
