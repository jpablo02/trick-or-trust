import { beforeAll, describe, expect, it } from 'vitest';
import { AGENT_KEY_FILE } from '../keystore.js';
import {
  agentKey,
  createFakeDpapi,
  createFakeProcess,
  createFakeRunner,
  createFakeTty,
  createMemoryFs,
  createVirtualClock,
} from '../testing/index.js';
import type { AgentCliDeps } from './init.js';
import { runProtect } from './protect.js';
import { PROTECT_MESSAGES } from './protect-messages.js';

const HOME = 'C:\\Users\\tester';
const STORE = `${HOME}\\.trick-or-trust\\agent`;
const SID = 'S-1-5-21-1-2-3-1001';
const USER = 'PC\\tester';
const SYSTEM = 'NT AUTHORITY\\SYSTEM';
const ok = (stdout = '') => ({ code: 0, stdout, timedOut: false });

let agent: Awaited<ReturnType<typeof agentKey>>;
beforeAll(async () => {
  agent = await agentKey();
});

function winWorld(env: Record<string, string> = { SystemRoot: 'C:\\Windows', USERPROFILE: HOME }) {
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
    proc: createFakeProcess({ env }),
  };
  return { fs, tty, deps };
}

const v1Text = (): string => JSON.stringify({ v: 1, privateJwk: agent.privateJwk });
const keyIn = (store: string): string => `${store}\\${AGENT_KEY_FILE}`;
const all = (t: { written: string[]; errors: string[] }): string => [...t.written, ...t.errors].join('');

describe('ttt-agent protect', () => {
  it('migrates a V1 key to V2 with the same DID and prints no secret', async () => {
    const { fs, tty, deps } = winWorld();
    fs.seedFile(keyIn(STORE), v1Text(), 0o600);
    expect(await runProtect(deps, { dpapi: createFakeDpapi() })).toBe(0);
    const file = JSON.parse(fs.read(keyIn(STORE)) as string) as { v: number; did: string };
    expect(file.v).toBe(2);
    expect(file.did).toBe(agent.did);
    expect(tty.written.join('')).toContain(agent.did);
    expect(all(tty)).not.toContain(agent.privateJwk.d);
  });

  it('changes nothing when run a second time', async () => {
    const { fs, tty, deps } = winWorld();
    const dpapi = createFakeDpapi();
    fs.seedFile(keyIn(STORE), v1Text(), 0o600);
    expect(await runProtect(deps, { dpapi })).toBe(0);
    const after = fs.read(keyIn(STORE));
    const writes = fs.calls['writeFileAtomic'];
    const protects = dpapi.protectCalls.length;
    expect(await runProtect(deps, { dpapi })).toBe(0);
    expect(fs.read(keyIn(STORE))).toBe(after);
    expect(fs.calls['writeFileAtomic']).toBe(writes);
    expect(dpapi.protectCalls.length).toBe(protects);
    expect(tty.written.join('')).toContain('already encrypted');
  });

  it('exits 1 when the key file is missing', async () => {
    const { fs, tty, deps } = winWorld();
    expect(await runProtect(deps, { dpapi: createFakeDpapi() })).toBe(1);
    expect(fs.read(keyIn(STORE))).toBeUndefined();
    expect(tty.errors.join('')).toContain('not a valid agent key');
  });

  it.each(['not json', '{"v":3}', '{"v":1,"privateJwk":{}}', ''])('exits 1 and keeps garbage key file %j', async (garbage) => {
    const { fs, tty, deps } = winWorld();
    fs.seedFile(keyIn(STORE), garbage, 0o600);
    const dpapi = createFakeDpapi();
    expect(await runProtect(deps, { dpapi })).toBe(1);
    expect(fs.read(keyIn(STORE))).toBe(garbage);
    expect(dpapi.protectCalls).toEqual([]);
    expect(tty.errors.join('')).toContain('not a valid agent key');
  });

  it('keeps the V1 key and exits 1 when DPAPI fails', async () => {
    const { fs, deps } = winWorld();
    fs.seedFile(keyIn(STORE), v1Text(), 0o600);
    const dpapi = createFakeDpapi();
    dpapi.failWith('dpapi_failed');
    expect(await runProtect(deps, { dpapi })).toBe(1);
    expect(fs.read(keyIn(STORE))).toBe(v1Text());
  });

  it('changes nothing on a non-Windows platform', async () => {
    const fs = createMemoryFs();
    const tty = createFakeTty();
    const deps: AgentCliDeps = { fs, tty, clock: createVirtualClock(0, false), proc: createFakeProcess() };
    expect(await runProtect(deps)).toBe(0);
    expect(tty.written.join('')).toContain(PROTECT_MESSAGES.notApplicable);
  });
});

describe('ttt-agent protect: Store_In_Workspace', () => {
  const CREW = `${HOME}\\.kiro\\crew\\workspace`;
  const ROOT = 'C:\\ws\\proj';
  const cases: readonly [string, string, boolean][] = [
    ['inside the Crew workspace', `${CREW}\\keys`, true],
    ['equal to the Crew workspace', CREW, true],
    ['inside TTT_WORKSPACE_ROOT', `${ROOT}\\keys`, true],
    ['equal to TTT_WORKSPACE_ROOT', ROOT, true],
    ['outside both', STORE, false],
    ['a sibling that only shares a name prefix', `${ROOT}2\\keys`, false],
  ];

  it.each(cases)('store %s', async (_name, store, warns) => {
    const { fs, tty, deps } = winWorld({ SystemRoot: 'C:\\Windows', USERPROFILE: HOME, TTT_WORKSPACE_ROOT: ROOT });
    fs.seedFile(keyIn(store), v1Text(), 0o600);
    expect(await runProtect(deps, { dpapi: createFakeDpapi(), store })).toBe(0);
    expect(tty.errors.join('').includes(PROTECT_MESSAGES.workspaceWarning)).toBe(warns);
    expect(tty.written.join('')).not.toContain(PROTECT_MESSAGES.workspaceSkipped);
  });

  it('prints the skipped note without USERPROFILE but still checks TTT_WORKSPACE_ROOT', async () => {
    const { fs, tty, deps } = winWorld({ SystemRoot: 'C:\\Windows', TTT_WORKSPACE_ROOT: ROOT });
    fs.seedFile(keyIn(`${ROOT}\\keys`), v1Text(), 0o600);
    expect(await runProtect(deps, { dpapi: createFakeDpapi(), store: `${ROOT}\\keys` })).toBe(0);
    expect(tty.written.join('')).toContain(PROTECT_MESSAGES.workspaceSkipped);
    expect(tty.errors.join('')).toContain(PROTECT_MESSAGES.workspaceWarning);
  });

  it('prints the skipped note and no warning without USERPROFILE and TTT_WORKSPACE_ROOT', async () => {
    const { fs, tty, deps } = winWorld({ SystemRoot: 'C:\\Windows' });
    fs.seedFile(keyIn(`${CREW}\\keys`), v1Text(), 0o600);
    expect(await runProtect(deps, { dpapi: createFakeDpapi(), store: `${CREW}\\keys` })).toBe(0);
    expect(tty.written.join('')).toContain(PROTECT_MESSAGES.workspaceSkipped);
    expect(tty.errors.join('')).not.toContain(PROTECT_MESSAGES.workspaceWarning);
  });
});
