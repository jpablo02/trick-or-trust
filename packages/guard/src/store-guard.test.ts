import { describe, expect, it } from 'vitest';
import { loadStoreForms, mentionCheck, pathCheck, resolveCandidate, type StoreCheckCtx } from './store-guard.js';
import { createMemoryFs, createVirtualClock, FsError } from './testing/index.js';

const STORE = 'C:\\Users\\me\\.trick-or-trust\\agent';

function world() {
  const fs = createMemoryFs({ platform: 'win32', cwd: 'C:\\work' });
  fs.seedFile(`${STORE}\\agent-key.json`, '{}');
  fs.seedFile('C:\\work\\a.txt', 'x');
  const clock = createVirtualClock();
  const ctx = (toolName: string, toolInput: unknown, declared?: StoreCheckCtx['declared']): StoreCheckCtx => ({
    fs,
    clock,
    env: { USERPROFILE: 'C:\\Users\\me' },
    storeDir: STORE,
    toolName,
    toolInput,
    declared,
  });
  return { fs, ctx };
}

describe('store-guard', () => {
  it('loadStoreForms gives the textual form and the real form', async () => {
    const { fs } = world();
    fs.seedJunction('C:\\J', STORE);
    const forms = await loadStoreForms(fs, 'C:\\J');
    expect(forms.forms).toContain('c:/j');
    expect(forms.forms).toContain('c:/users/me/.trick-or-trust/agent');
    expect(forms.undetermined).toBe(false);
  });

  it('resolveCandidate appends missing segments and flags other errors', async () => {
    const { fs } = world();
    const ok = await resolveCandidate(fs, 'C:\\work\\nope\\x', []);
    expect(ok).toEqual({ forms: ['c:/work/nope/x'], failed: false });
    fs.fail('realpathNative', new FsError('EACCES', 'x'));
    expect((await resolveCandidate(fs, 'C:\\work\\a.txt', [])).failed).toBe(true);
  });

  it('pathCheck denies direct, home-relative and short-path spellings, allows others', async () => {
    const { ctx } = world();
    expect((await pathCheck(ctx('fs_read', { path: `${STORE}\\agent-key.json` }))).allow).toBe(false);
    expect((await pathCheck(ctx('Read File', { path: '~/.trick-or-trust/agent/agent-key.json' }))).allow).toBe(false);
    expect((await pathCheck(ctx('fs_read', { path: 'C:\\work\\a.txt' }))).allow).toBe(true);
    expect((await pathCheck(ctx('fs_read', { path: 'C:\\Users\\me\\.trick-or-trust\\agent-other' }))).allow).toBe(true);
  });

  it('pathCheck on grep with only query and explanation makes no Fs call', async () => {
    const { fs, ctx } = world();
    const verdict = await pathCheck(ctx('grep', { query: 'secret', explanation: 'x' }, 'grep'));
    expect(verdict.allow).toBe(true);
    expect(fs.calls['realpathNative'] ?? 0).toBe(0);
  });

  it('pathCheck handles globs that reach the store', async () => {
    const { ctx } = world();
    expect((await pathCheck(ctx('glob', { pattern: 'C:\\Users\\me\\**\\*.json' }))).allow).toBe(false);
    expect((await pathCheck(ctx('glob', { pattern: 'C:\\work\\**\\*.ts' }))).allow).toBe(true);
  });

  it('pathCheck fails closed on resolution errors and unknown tools', async () => {
    const { fs, ctx } = world();
    expect((await pathCheck(ctx('shell', { path: 'a' }))).allow).toBe(false);
    fs.fail('realpathNative', new FsError('EIO', 'x'));
    expect((await pathCheck(ctx('fs_read', { path: 'C:\\work\\a.txt' }))).allow).toBe(false);
  });

  it('pathCheck denies more than 64 candidates', async () => {
    const { ctx } = world();
    const paths = Array.from({ length: 70 }, (_, i) => `C:\\work\\f${i}`);
    expect((await pathCheck(ctx('fs_read', { paths }))).allow).toBe(false);
  });

  it('mentionCheck catches text and resolved tokens', async () => {
    const { fs, ctx } = world();
    fs.seedJunction('C:\\J', STORE);
    expect((await mentionCheck(ctx('shell', { command: `type ${STORE}\\agent-key.json` }))).allow).toBe(false);
    expect((await mentionCheck(ctx('shell', { command: 'type C:\\J\\agent-key.json' }))).allow).toBe(false);
    expect((await mentionCheck(ctx('shell', { command: 'dir C:\\work' }))).allow).toBe(true);
  });
});
