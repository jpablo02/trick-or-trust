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
import { STATUS_MESSAGES } from './init-messages.js';
import { runInit, type AgentCliDeps } from './init.js';
import { PROTECT_MESSAGES } from './protect-messages.js';
import { runStatus } from './status.js';

const HOME = 'C:\\Users\\tester';
const STORE = `${HOME}\\.trick-or-trust\\agent`;
const CREW = `${HOME}\\.kiro\\crew\\workspace`;
const ROOT = 'C:\\ws\\proj';
const SID = 'S-1-5-21-1-2-3-1001';
const USER = 'PC\\tester';
const SYSTEM = 'NT AUTHORITY\\SYSTEM';
const ok = (stdout = '') => ({ code: 0, stdout, timedOut: false });

let agent: Awaited<ReturnType<typeof agentKey>>;
beforeAll(async () => {
  agent = await agentKey();
});

function winWorld(env: Record<string, string> = { SystemRoot: 'C:\\Windows', USERPROFILE: HOME, TTT_WORKSPACE_ROOT: ROOT }, extraAce?: string) {
  const fs = createMemoryFs({ platform: 'win32' });
  const tty = createFakeTty();
  const runner = createFakeRunner((call) => {
    if (call.file.endsWith('whoami.exe')) return ok(`"${USER}","${SID}"\r\n`);
    if (call.file.endsWith('powershell.exe')) return ok(`${USER}\r\n${SYSTEM}\r\n`);
    if (call.args.length > 1) return ok();
    const path = call.args[0] ?? '';
    const isFile = /\.json$/.test(path);
    const aces = isFile ? [`${USER}:(F)`, `${SYSTEM}:(F)`] : [`${USER}:(OI)(CI)(F)`, `${SYSTEM}:(OI)(CI)(F)`];
    if (extraAce !== undefined) aces.push(extraAce);
    return ok([`${path} ${aces[0]}`, ...aces.slice(1).map((a) => `       ${a}`), '', 'Successfully processed 1 files'].join('\r\n'));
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

const text = (t: { written: string[]; errors: string[] }): string => [...t.written, ...t.errors].join('');

describe('ttt-agent status: protection line', () => {
  it('reports strong for a V2 key, a verified ACL and a store outside workspaces', async () => {
    const { tty, deps } = winWorld();
    const dpapi = createFakeDpapi();
    expect(await runInit(deps, { dpapi })).toBe(0);
    tty.written.length = 0;
    expect(await runStatus(deps, { dpapi })).toBe(0);
    const out = tty.written.join('');
    expect(out).toContain('protection: strong');
    expect(out).not.toContain('Fix:');
  });

  it('reports weak with the key file remedy for a V1 key', async () => {
    const { fs, tty, deps } = winWorld();
    fs.seedFile(`${STORE}\\${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }), 0o600);
    expect(await runStatus(deps, { dpapi: createFakeDpapi() })).toBe(0);
    const out = tty.written.join('');
    expect(out).toContain('protection: weak');
    expect(out).toContain(STATUS_MESSAGES.remedyKeyFile);
    expect(out).not.toContain(STATUS_MESSAGES.remedyAcl);
    expect(out).not.toContain(STATUS_MESSAGES.remedyWorkspace);
  });

  it('reports weak with the ACL remedy when the ACL has an extra principal', async () => {
    const { tty, deps } = winWorld(undefined, 'BUILTIN\\Users:(RX)');
    const dpapi = createFakeDpapi();
    expect(await runInit(deps, { dpapi })).toBe(0);
    tty.written.length = 0;
    expect(await runStatus(deps, { dpapi })).toBe(0);
    const out = tty.written.join('');
    expect(out).toContain('protection: weak');
    expect(out).toContain(STATUS_MESSAGES.remedyAcl);
  });

  it('reports mode-only on a non-Windows platform', async () => {
    const fs = createMemoryFs();
    const tty = createFakeTty();
    const deps: AgentCliDeps = { fs, tty, clock: createVirtualClock(0, false), proc: createFakeProcess() };
    expect(await runInit(deps)).toBe(0);
    tty.written.length = 0;
    expect(await runStatus(deps)).toBe(0);
    const out = tty.written.join('');
    expect(out).toContain('protection: mode-only');
    expect(out).not.toContain('Fix:');
  });
});

describe('ttt-agent status: Store_In_Workspace', () => {
  const cases: readonly [string, string, boolean][] = [
    ['inside the Crew workspace', `${CREW}\\keys`, true],
    ['equal to the Crew workspace', CREW, true],
    ['inside TTT_WORKSPACE_ROOT', `${ROOT}\\keys`, true],
    ['equal to TTT_WORKSPACE_ROOT', ROOT, true],
    ['outside both', STORE, false],
  ];

  it.each(cases)('store %s', async (_name, store, inWorkspace) => {
    const { tty, deps } = winWorld();
    const dpapi = createFakeDpapi();
    expect(await runInit(deps, { dpapi, store })).toBe(0);
    tty.written.length = 0;
    expect(await runStatus(deps, { dpapi, store })).toBe(0);
    const out = tty.written.join('');
    expect(out).toContain(inWorkspace ? 'protection: weak' : 'protection: strong');
    expect(out.includes(STATUS_MESSAGES.remedyWorkspace)).toBe(inWorkspace);
  });

  it('prints the skipped note without USERPROFILE and still honors TTT_WORKSPACE_ROOT', async () => {
    const store = `${ROOT}\\keys`;
    const { tty, deps } = winWorld({ SystemRoot: 'C:\\Windows', TTT_WORKSPACE_ROOT: ROOT });
    const dpapi = createFakeDpapi();
    expect(await runInit(deps, { dpapi, store })).toBe(0);
    tty.written.length = 0;
    expect(await runStatus(deps, { dpapi, store })).toBe(0);
    expect(tty.written.join('')).toContain(PROTECT_MESSAGES.workspaceSkipped);
    expect(tty.written.join('')).toContain(STATUS_MESSAGES.remedyWorkspace);
  });

  it('fails with exit 1 when the key file is garbage', async () => {
    const { fs, tty, deps } = winWorld();
    fs.seedFile(`${STORE}\\${AGENT_KEY_FILE}`, 'garbage', 0o600);
    expect(await runStatus(deps, { dpapi: createFakeDpapi() })).toBe(1);
    expect(text(tty)).toContain('could not be read');
  });
});

describe('ttt-agent status: missing and undecryptable keys', () => {
  it('keeps the noKey wording and the init suggestion when there is no key file', async () => {
    const { tty, deps } = winWorld();
    expect(await runStatus(deps, { dpapi: createFakeDpapi() })).toBe(1);
    const out = text(tty);
    expect(out).toContain('No agent key found');
    expect(out).toContain('Run "ttt-agent init"');
  });

  it('says the key cannot be decrypted, without suggesting init, when the Dpapi fails', async () => {
    const { tty, deps } = winWorld();
    const dpapi = createFakeDpapi();
    expect(await runInit(deps, { dpapi })).toBe(0);
    tty.written.length = 0;
    dpapi.failWith('dpapi_failed');
    expect(await runStatus(deps, { dpapi })).toBe(1);
    const out = text(tty);
    expect(out).toContain('cannot be decrypted');
    expect(out).not.toContain('Run "ttt-agent init"');
    expect(out).not.toContain('No agent key found');
  });

  it('reads a protected key through the shared Dpapi helper when a runner is present', async () => {
    const { tty, deps } = winWorld();
    const dpapi = createFakeDpapi();
    expect(await runInit(deps, { dpapi })).toBe(0);
    tty.written.length = 0;
    // No Dpapi override and a fake runner that cannot decrypt: undecryptable, never "no key".
    expect(await runStatus(deps)).toBe(1);
    expect(text(tty)).toContain('cannot be decrypted');
  });
});
