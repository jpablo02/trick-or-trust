import { describe, expect, it } from 'vitest';
import { ACL_TIMEOUT_MS, hardenStore, resolvePrincipals, verifyStore, type AclDeps } from './acl.js';
import { createFakeProcess, createFakeRunner, createMemoryFs, type RunnerCall, type RunnerHandler } from './testing/index.js';

const ROOT = 'C:\\Windows';
const SYS32 = `${ROOT}\\System32`;
const DIR = 'C:\\Users\\bob\\.trick-or-trust\\agent';
const KEY = `${DIR}\\agent-key.json`;
const SID = 'S-1-5-21-1-2-3-1001';
const USER = 'PC\\bob';
const SYSTEM = 'NT AUTHORITY\\SYSTEM';

const ok = (stdout = '') => ({ code: 0, stdout, timedOut: false });

function world(env: Record<string, string> = { SystemRoot: ROOT }, withKey = true) {
  const fs = createMemoryFs({ platform: 'win32' });
  fs.seedDir(DIR);
  if (withKey) fs.seedFile(KEY, '{}');
  return { fs, proc: createFakeProcess({ env }) };
}

function icaclsOut(path: string, aces: readonly string[]): string {
  const [first = '', ...rest] = aces;
  return [`${path} ${first}`, ...rest.map((a) => `       ${a}`), '', 'Successfully processed 1 files; Failed processing 0 files'].join('\r\n');
}

function handler(over: { dirAces?: string[]; fileAces?: string[] } = {}): RunnerHandler {
  const dirAces = over.dirAces ?? [`${USER}:(OI)(CI)(F)`, `${SYSTEM}:(OI)(CI)(F)`];
  const fileAces = over.fileAces ?? [`${USER}:(F)`, `${SYSTEM}:(F)`];
  return (call: RunnerCall) => {
    if (call.file.endsWith('whoami.exe')) return ok(`"${USER}","${SID}"\r\n`);
    if (call.file.endsWith('powershell.exe')) return ok(`${USER}\r\n${SYSTEM}\r\n`);
    const path = call.args[0] ?? '';
    return ok(path === DIR ? icaclsOut(path, dirAces) : icaclsOut(path, fileAces));
  };
}

function deps(w: ReturnType<typeof world>, runner?: ReturnType<typeof createFakeRunner>): AclDeps {
  return { fs: w.fs, proc: w.proc, runner };
}

describe('hardenStore', () => {
  it('runs reset, then inheritance removal, then grant, for the dir and each existing file', async () => {
    const w = world();
    const runner = createFakeRunner(handler());
    expect(await hardenStore(deps(w, runner), DIR)).toEqual({ ok: true });
    const icacls = runner.calls.filter((c) => c.file === `${SYS32}\\icacls.exe`);
    expect(icacls.map((c) => [c.args[0], c.args[1]])).toEqual([
      [DIR, '/reset'],
      [DIR, '/inheritance:r'],
      [DIR, '/grant:r'],
      [KEY, '/reset'],
      [KEY, '/inheritance:r'],
      [KEY, '/grant:r'],
    ]);
    expect(icacls[2]?.args).toEqual([DIR, '/grant:r', `*${SID}:(OI)(CI)F`, '/grant:r', '*S-1-5-18:(OI)(CI)F']);
    expect(icacls[5]?.args).toEqual([KEY, '/grant:r', `*${SID}:F`, '/grant:r', '*S-1-5-18:F']);
    expect(runner.calls[0]?.file).toBe(`${SYS32}\\whoami.exe`);
    expect(runner.calls.every((c) => c.timeoutMs === ACL_TIMEOUT_MS)).toBe(true);
  });

  it('treats a timeout as failure and stops running further calls', async () => {
    const w = world();
    const base = handler();
    const runner = createFakeRunner((c) =>
      c.args[1] === '/inheritance:r' ? { code: null, stdout: '', timedOut: true } : base(c),
    );
    expect(await hardenStore(deps(w, runner), DIR)).toEqual({ ok: false });
    expect(runner.calls.some((c) => c.args[1] === '/grant:r')).toBe(false);
  });

  it('fails when icacls exits non-zero', async () => {
    const w = world();
    const base = handler();
    const runner = createFakeRunner((c) => (c.args[1] === '/reset' ? { code: 5, stdout: '', timedOut: false } : base(c)));
    expect(await hardenStore(deps(w, runner), DIR)).toEqual({ ok: false });
  });

  it('fails closed without a runner, without running anything', async () => {
    expect(await hardenStore(deps(world()), DIR)).toEqual({ ok: false });
  });

  it('fails closed when SystemRoot is unset or blank, and starts no process', async () => {
    for (const env of [{}, { SystemRoot: '  ' }]) {
      const runner = createFakeRunner(handler());
      expect(await hardenStore(deps(world(env), runner), DIR)).toEqual({ ok: false });
      expect(runner.calls).toHaveLength(0);
    }
  });
});

describe('resolvePrincipals', () => {
  it('returns SID and account names', async () => {
    const runner = createFakeRunner(handler());
    expect(await resolvePrincipals(deps(world(), runner))).toEqual({
      ok: true,
      sid: SID,
      userName: USER,
      systemName: SYSTEM,
    });
  });

  it('fails when the runner is missing, SystemRoot is unset, or powershell times out', async () => {
    expect(await resolvePrincipals(deps(world()))).toEqual({ ok: false });
    expect(await resolvePrincipals(deps(world({}), createFakeRunner(handler())))).toEqual({ ok: false });
    const base = handler();
    const runner = createFakeRunner((c) => (c.file.endsWith('powershell.exe') ? { code: null, stdout: '', timedOut: true } : base(c)));
    expect(await resolvePrincipals(deps(world(), runner))).toEqual({ ok: false });
  });
});

describe('verifyStore', () => {
  it('accepts exactly the current user and SYSTEM with Full control', async () => {
    const runner = createFakeRunner(handler());
    expect(await verifyStore(deps(world(), runner), DIR)).toEqual({ ok: true });
  });

  it('rejects an extra principal on the directory', async () => {
    const dirAces = [`${USER}:(OI)(CI)(F)`, `${SYSTEM}:(OI)(CI)(F)`, 'BUILTIN\\Users:(OI)(CI)(RX)'];
    const runner = createFakeRunner(handler({ dirAces }));
    expect(await verifyStore(deps(world(), runner), DIR)).toEqual({ ok: false });
  });

  it('rejects an inherited entry on the directory', async () => {
    const dirAces = [`${USER}:(I)(OI)(CI)(F)`, `${SYSTEM}:(I)(OI)(CI)(F)`];
    const runner = createFakeRunner(handler({ dirAces }));
    expect(await verifyStore(deps(world(), runner), DIR)).toEqual({ ok: false });
  });

  it('rejects a file where the user lacks Full control', async () => {
    const runner = createFakeRunner(handler({ fileAces: [`${USER}:(R)`, `${SYSTEM}:(F)`] }));
    expect(await verifyStore(deps(world(), runner), DIR)).toEqual({ ok: false });
  });

  it('rejects when icacls output has no entries', async () => {
    const base = handler();
    const runner = createFakeRunner((c) => (c.file.endsWith('icacls.exe') ? ok('') : base(c)));
    expect(await verifyStore(deps(world(), runner), DIR)).toEqual({ ok: false });
  });

  it('treats an icacls timeout as failure', async () => {
    const base = handler();
    const runner = createFakeRunner((c) => (c.file.endsWith('icacls.exe') ? { code: null, stdout: '', timedOut: true } : base(c)));
    expect(await verifyStore(deps(world(), runner), DIR)).toEqual({ ok: false });
  });

  it('fails closed without a runner or with SystemRoot unset', async () => {
    expect(await verifyStore(deps(world()), DIR)).toEqual({ ok: false });
    const runner = createFakeRunner(handler());
    expect(await verifyStore(deps(world({}), runner), DIR)).toEqual({ ok: false });
    expect(runner.calls).toHaveLength(0);
  });
});
