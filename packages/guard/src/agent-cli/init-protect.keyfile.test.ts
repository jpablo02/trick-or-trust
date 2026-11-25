// `ttt-agent init` and `ttt-agent protect` with a missing key file and with an undecryptable v2 key file
// (guard-retry-key-bind-fixes). Neither command decrypts a v2 key, so an undecryptable key is left alone.
import { describe, expect, it } from 'vitest';
import { AGENT_KEY_FILE } from '../keystore.js';
import {
  createFakeDpapi,
  createFakeProcess,
  createFakeRunner,
  createFakeTty,
  createMemoryFs,
  createVirtualClock,
} from '../testing/index.js';
import { INIT_MESSAGES } from './init-messages.js';
import { runInit, type AgentCliDeps } from './init.js';
import { runProtect } from './protect.js';

const HOME = 'C:\\Users\\tester';
const STORE = `${HOME}\\.trick-or-trust\\agent`;
const KEY = `${STORE}\\${AGENT_KEY_FILE}`;
const SID = 'S-1-5-21-1-2-3-1001';
const USER = 'PC\\tester';
const SYSTEM = 'NT AUTHORITY\\SYSTEM';
const ok = (stdout = '') => ({ code: 0, stdout, timedOut: false });

function winWorld() {
  const fs = createMemoryFs({ platform: 'win32' });
  const tty = createFakeTty();
  const runner = createFakeRunner((call) => {
    if (call.file.endsWith('whoami.exe')) return ok(`"${USER}","${SID}"\r\n`);
    if (call.file.endsWith('powershell.exe')) return ok(`${USER}\r\n${SYSTEM}\r\n`);
    if (call.args.length > 1) return ok();
    const path = call.args[0] ?? '';
    const aces = /\.json$/.test(path) ? [`${USER}:(F)`, `${SYSTEM}:(F)`] : [`${USER}:(OI)(CI)(F)`, `${SYSTEM}:(OI)(CI)(F)`];
    return ok([`${path} ${aces[0]}`, `       ${aces[1]}`, '', 'Successfully processed 1 files'].join('\r\n'));
  });
  const deps: AgentCliDeps = {
    fs,
    tty,
    runner,
    clock: createVirtualClock(1_700_000_000_000, false),
    proc: createFakeProcess({ env: { SystemRoot: 'C:\\Windows', USERPROFILE: HOME } }),
  };
  return { fs, tty, deps };
}

const all = (t: { written: string[]; errors: string[] }): string => [...t.written, ...t.errors].join('');

/** Creates a protected (v2) key with a working Dpapi, then returns what must never be printed. */
async function seedProtectedKey() {
  const world = winWorld();
  const working = createFakeDpapi();
  expect(await runInit(world.deps, { dpapi: working })).toBe(0);
  const file = JSON.parse(world.fs.read(KEY) as string) as { v: number; did: string; blob: string };
  expect(file.v).toBe(2);
  const plain = working.protectCalls[0] as string;
  const d = (JSON.parse(Buffer.from(plain, 'base64').toString('utf8')) as { d: string }).d;
  world.tty.written.length = 0;
  world.tty.errors.length = 0;
  const failing = createFakeDpapi();
  failing.failWith('dpapi_failed');
  return { ...world, file, failing, secrets: [file.blob, plain, d] };
}

describe('ttt-agent init: missing and undecryptable key file', () => {
  it('with no key file it creates a protected key, exits 0 and prints only the DID', async () => {
    const { fs, tty, deps } = winWorld();
    const dpapi = createFakeDpapi();
    expect(await runInit(deps, { dpapi })).toBe(0);
    const file = JSON.parse(fs.read(KEY) as string) as { v: number; did: string; blob: string };
    expect(file.v).toBe(2);
    expect(all(tty)).toContain(file.did);
    const plain = dpapi.protectCalls[0] as string;
    const d = (JSON.parse(Buffer.from(plain, 'base64').toString('utf8')) as { d: string }).d;
    for (const secret of [file.blob, plain, d]) expect(all(tty)).not.toContain(secret);
  });

  it('with no key file and no way to encrypt it exits 1, writes nothing and prints a clear message', async () => {
    const { fs, tty, deps } = winWorld();
    const noRunner: AgentCliDeps = { ...deps, runner: undefined as never };
    expect(await runInit(noRunner)).toBe(1);
    expect(fs.read(KEY)).toBeUndefined();
    expect(tty.errors.join('')).toContain('Could not encrypt the agent key');
  });

  it('with an undecryptable v2 key it leaves the file alone, never decrypts and exits 0', async () => {
    const { fs, tty, deps, file, failing, secrets } = await seedProtectedKey();
    const before = fs.read(KEY);
    const writes = fs.calls['writeFileAtomic'];
    expect(await runInit(deps, { dpapi: failing })).toBe(0);
    expect(fs.read(KEY)).toBe(before);
    expect(fs.calls['writeFileAtomic']).toBe(writes);
    expect(failing.unprotectCalls).toEqual([]);
    expect(failing.protectCalls).toEqual([]);
    expect(all(tty)).toContain('already has a key');
    expect(all(tty)).toContain(file.did);
    for (const secret of secrets) expect(all(tty)).not.toContain(secret);
  });

  it('with a v2 blob that belongs to another user it still never replaces the key', async () => {
    const { fs, tty, deps, file, secrets } = await seedProtectedKey();
    const foreign = JSON.stringify({ ...file, blob: Buffer.from('another user blob').toString('base64') });
    fs.seedFile(KEY, foreign, 0o600);
    expect(await runInit(deps, { dpapi: createFakeDpapi() })).toBe(0);
    expect(fs.read(KEY)).toBe(foreign);
    expect(all(tty)).toContain('already has a key');
    for (const secret of secrets) expect(all(tty)).not.toContain(secret);
  });

  it('the existing-key message does not suggest anything destructive', () => {
    expect(INIT_MESSAGES.existing).toContain('left untouched');
  });
});

describe('ttt-agent protect: missing and undecryptable key file', () => {
  it('with no key file it exits 1 with the invalid-key message and creates nothing', async () => {
    const { fs, tty, deps } = winWorld();
    const dpapi = createFakeDpapi();
    expect(await runProtect(deps, { dpapi })).toBe(1);
    expect(fs.read(KEY)).toBeUndefined();
    expect(dpapi.protectCalls).toEqual([]);
    expect(dpapi.unprotectCalls).toEqual([]);
    expect(tty.errors.join('')).toContain('not a valid agent key');
    expect(tty.written.join('')).toBe('');
  });

  it('with an undecryptable v2 key it reports it is already encrypted, exits 0 and leaves the file alone', async () => {
    const { fs, tty, deps, file, failing, secrets } = await seedProtectedKey();
    const before = fs.read(KEY);
    const writes = fs.calls['writeFileAtomic'];
    expect(await runProtect(deps, { dpapi: failing })).toBe(0);
    expect(fs.read(KEY)).toBe(before);
    expect(fs.calls['writeFileAtomic']).toBe(writes);
    expect(failing.unprotectCalls).toEqual([]);
    expect(failing.protectCalls).toEqual([]);
    expect(all(tty)).toContain('already encrypted');
    expect(all(tty)).toContain(file.did);
    for (const secret of secrets) expect(all(tty)).not.toContain(secret);
  });

  it('with a corrupted v2 file it exits 1, keeps the file and prints no blob', async () => {
    const { fs, tty, deps, file, failing, secrets } = await seedProtectedKey();
    const corrupted = JSON.stringify({ ...file, did: 'did:jwk:not-a-valid-did' }).slice(0, -2);
    fs.seedFile(KEY, corrupted, 0o600);
    expect(await runProtect(deps, { dpapi: failing })).toBe(1);
    expect(fs.read(KEY)).toBe(corrupted);
    expect(tty.errors.join('')).toContain('not a valid agent key');
    for (const secret of secrets) expect(all(tty)).not.toContain(secret);
  });
});
