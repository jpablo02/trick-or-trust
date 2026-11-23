import { issueBinding, jwkToDid } from '@trick-or-trust/seal';
import { beforeAll, describe, expect, it } from 'vitest';
import { AGENT_KEY_FILE, BINDING_FILE } from '../keystore.js';
import {
  agentKey,
  createFakeDpapi,
  createFakeProcess,
  createFakeRunner,
  createFakeTty,
  createMemoryFs,
  createVirtualClock,
  ownerKey,
  FsError,
  type MemoryFs,
} from '../testing/index.js';
import { INIT_MESSAGES, STATUS_MESSAGES } from './init-messages.js';
import { runInit, type AgentCliDeps } from './init.js';
import { runStatus } from './status.js';

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;
const STORE = '/home/tester/.trick-or-trust/agent';

let owner: Awaited<ReturnType<typeof ownerKey>>;
let agent: Awaited<ReturnType<typeof agentKey>>;
beforeAll(async () => {
  owner = await ownerKey();
  agent = await agentKey();
});

function world(fsOptions: Parameters<typeof createMemoryFs>[0] = {}, env: Record<string, string> = {}) {
  const fs = createMemoryFs(fsOptions);
  const tty = createFakeTty();
  const deps: AgentCliDeps = {
    fs,
    tty,
    clock: createVirtualClock(NOW, false),
    proc: createFakeProcess({ env }),
  };
  return { fs, tty, deps };
}

const out = (t: { written: string[]; errors: string[] }): string => [...t.written, ...t.errors].join('');

describe('ttt-agent init', () => {
  it('creates a key in the documented format with private modes and prints the DID only', async () => {
    const { fs, tty, deps } = world();
    expect(await runInit(deps)).toBe(0);
    const file = JSON.parse(fs.read(`${STORE}/${AGENT_KEY_FILE}`) as string) as {
      v: number;
      privateJwk: { kty: string; crv: string; x: string; y: string; d: string };
    };
    expect(file.v).toBe(1);
    const { d, ...pub } = file.privateJwk;
    expect(jwkToDid(pub)).toMatchObject({ ok: true });
    expect(fs.modeOf(`${STORE}/${AGENT_KEY_FILE}`)).toBe(0o600);
    expect(fs.modeOf(STORE)).toBe(0o700);
    expect(out(tty)).toContain('did:jwk:');
    expect(out(tty)).not.toContain(d);
  });

  it('keeps an existing valid key untouched and prints its DID', async () => {
    const { fs, tty, deps } = world();
    expect(await runInit(deps)).toBe(0);
    const before = fs.read(`${STORE}/${AGENT_KEY_FILE}`);
    const writes = fs.calls['writeFileAtomic'];
    expect(await runInit(deps)).toBe(0);
    expect(fs.read(`${STORE}/${AGENT_KEY_FILE}`)).toBe(before);
    expect(fs.calls['writeFileAtomic']).toBe(writes);
    expect(tty.written[1]).toContain('already has a key');
  });

  it('never overwrites an invalid key file', async () => {
    const { fs, tty, deps } = world();
    fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, 'not json', 0o600);
    expect(await runInit(deps)).toBe(1);
    expect(fs.read(`${STORE}/${AGENT_KEY_FILE}`)).toBe('not json');
    expect(tty.errors.join('')).toContain('not a valid agent key');
  });

  it('refuses a store inside a Git work tree and names the path', async () => {
    const { fs, tty, deps } = world();
    fs.seedDir('/work/repo/.git');
    const before = fs.list();
    expect(await runInit(deps, { store: '/work/repo/keys' })).toBe(1);
    expect(tty.errors.join('')).toContain('/work/repo/keys');
    expect(fs.list()).toEqual(before);
  });

  it('reads the store from TTT_AGENT_STORE', async () => {
    const { fs, deps } = world({}, { TTT_AGENT_STORE: '/custom/store' });
    expect(await runInit(deps)).toBe(0);
    expect(fs.read(`/custom/store/${AGENT_KEY_FILE}`)).toBeDefined();
  });

  it('leaves no file and names the cause when the write fails', async () => {
    const { fs, tty, deps } = world();
    fs.fail('writeFileAtomic', new FsError('ENOSPC', 'x'));
    expect(await runInit(deps)).toBe(1);
    expect(fs.read(`${STORE}/${AGENT_KEY_FILE}`)).toBeUndefined();
    expect(tty.errors.join('')).toContain('ENOSPC');
  });

  it('warns about permissions on win32 and still creates the key', async () => {
    const { fs, tty, deps } = world({ platform: 'win32' });
    expect(await runInit(deps, { dpapi: createFakeDpapi() })).toBe(0);
    expect(tty.errors.join('')).toContain('Windows cannot limit');
    expect(fs.read('C:\\Users\\tester\\.trick-or-trust\\agent\\agent-key.json')).toBeDefined();
  });

  it('keeps every message template within 120 characters', () => {
    for (const t of [...Object.values(INIT_MESSAGES), ...Object.values(STATUS_MESSAGES)]) {
      expect(t.replace(/\{\w+\}/g, '').length).toBeLessThanOrEqual(120);
    }
  });
});

describe('ttt-agent status', () => {
  const seedKey = (fs: MemoryFs): void =>
    fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }), 0o600);

  async function seedBinding(fs: MemoryFs, ttl: number, issuedAt = NOW): Promise<void> {
    const r = await issueBinding(
      { ownerKey: owner.signer, agentDid: agent.did, expiresAt: issuedAt + ttl },
      { clock: () => issuedAt },
    );
    if (!r.ok) throw new Error('issue failed');
    fs.seedFile(`${STORE}/${BINDING_FILE}`, JSON.stringify({ v: 1, credential: r.value.credential }));
  }

  it('prints the DID, expiry and valid for a good binding', async () => {
    const { fs, tty, deps } = world();
    seedKey(fs);
    await seedBinding(fs, 10 * DAY);
    expect(await runStatus(deps)).toBe(0);
    const text = out(tty);
    expect(text).toContain(agent.did);
    expect(text).toContain(new Date(NOW + 10 * DAY).toISOString());
    expect(text).toContain('Binding status: valid');
    expect(text).not.toContain('not valid');
  });

  it('prints not valid with the expiry for an expired binding', async () => {
    const { fs, tty, deps } = world();
    seedKey(fs);
    await seedBinding(fs, DAY, NOW - 5 * DAY);
    expect(await runStatus(deps)).toBe(0);
    expect(out(tty)).toContain('not valid (expired)');
    expect(out(tty)).toContain(new Date(NOW - 4 * DAY).toISOString());
  });

  it('says no binding exists when the store has none', async () => {
    const { fs, tty, deps } = world();
    seedKey(fs);
    expect(await runStatus(deps)).toBe(0);
    expect(out(tty)).toContain(agent.did);
    expect(out(tty)).toContain('No binding exists');
    expect(out(tty)).toContain('not valid');
  });

  it('fails when there is no agent key', async () => {
    const { tty, deps } = world();
    expect(await runStatus(deps)).toBe(1);
    expect(tty.errors.join('')).toContain('ttt-agent init');
  });
});

describe('ttt-agent init on Windows', () => {
  const HOME = 'C:\\Users\\tester';
  const WIN_STORE = `${HOME}\\.trick-or-trust\\agent`;
  const WIN_KEY = `${WIN_STORE}\\${AGENT_KEY_FILE}`;
  const SID = 'S-1-5-21-1-2-3-1001';
  const USER = 'PC\\tester';
  const SYSTEM = 'NT AUTHORITY\\SYSTEM';
  const ok = (stdout = '') => ({ code: 0, stdout, timedOut: false });

  function winWorld(events: string[] = []) {
    const fs = createMemoryFs({ platform: 'win32' });
    const tty = createFakeTty();
    const runner = createFakeRunner((call) => {
      if (call.file.endsWith('whoami.exe')) return ok(`"${USER}","${SID}"\r\n`);
      if (call.file.endsWith('powershell.exe')) return ok(`${USER}\r\n${SYSTEM}\r\n`);
      const path = call.args[0] ?? '';
      if (call.args[1] === '/reset') events.push(path.endsWith('.json') ? 'acl:key' : 'acl:dir');
      if (call.args.length > 1) return ok();
      const aces = /\.json$/.test(path) ? [`${USER}:(F)`, `${SYSTEM}:(F)`] : [`${USER}:(OI)(CI)(F)`, `${SYSTEM}:(OI)(CI)(F)`];
      return ok([`${path} ${aces[0]}`, `       ${aces[1]}`, '', 'Successfully processed 1 files'].join('\r\n'));
    });
    const deps: AgentCliDeps = {
      fs,
      tty,
      runner,
      clock: createVirtualClock(NOW, false),
      proc: createFakeProcess({ env: { SystemRoot: 'C:\\Windows', USERPROFILE: HOME } }),
    };
    return { fs, tty, deps };
  }

  it('creates the directory, restricts its ACL, encrypts, writes the key, then restricts the key', async () => {
    const events: string[] = [];
    const { fs, deps } = winWorld(events);
    const dpapi = createFakeDpapi();
    const mkdirp = fs.mkdirp.bind(fs);
    const write = fs.writeFileAtomic.bind(fs);
    const protect = dpapi.protect.bind(dpapi);
    fs.mkdirp = async (p, m) => {
      events.push('mkdir');
      return mkdirp(p, m);
    };
    fs.writeFileAtomic = async (p, d, m) => {
      events.push('write');
      return write(p, d, m);
    };
    dpapi.protect = async (plain) => {
      events.push('dpapi');
      return protect(plain);
    };
    expect(await runInit(deps, { dpapi })).toBe(0);
    expect(events).toEqual(['mkdir', 'acl:dir', 'dpapi', 'write', 'acl:dir', 'acl:key']);
    const file = JSON.parse(fs.read(WIN_KEY) as string) as { v: number; blob: string };
    expect(file.v).toBe(2);
    expect(fs.read(WIN_KEY)).not.toContain('"d"');
  });

  it('writes no key file and exits 1 when DPAPI fails', async () => {
    const { fs, tty, deps } = winWorld();
    const dpapi = createFakeDpapi();
    dpapi.failWith('dpapi_failed');
    expect(await runInit(deps, { dpapi })).toBe(1);
    expect(fs.read(WIN_KEY)).toBeUndefined();
    expect(fs.list().some((p) => p.endsWith('.json'))).toBe(false);
    expect(tty.errors.join('')).toContain('dpapi_failed');
    expect(tty.written.join('')).not.toContain('did:jwk:');
  });

  it('exits 1 without a key file when no DPAPI is available', async () => {
    const { fs, tty, deps } = winWorld();
    const bare: AgentCliDeps = { fs: deps.fs, tty: deps.tty, clock: deps.clock, proc: deps.proc };
    expect(await runInit(bare)).toBe(1);
    expect(fs.read(WIN_KEY)).toBeUndefined();
    expect(tty.errors.join('')).toContain('dpapi_unsupported');
  });

  it('hints at "ttt-agent protect" for an existing V1 key and leaves it untouched', async () => {
    const { fs, tty, deps } = winWorld();
    const text = JSON.stringify({ v: 1, privateJwk: agent.privateJwk });
    fs.seedFile(WIN_KEY, text, 0o600);
    expect(await runInit(deps, { dpapi: createFakeDpapi() })).toBe(0);
    expect(fs.read(WIN_KEY)).toBe(text);
    expect(tty.written.join('')).toContain(INIT_MESSAGES.protectHint);
  });

  it('gives no protect hint for an existing V2 key', async () => {
    const { tty, deps } = winWorld();
    const dpapi = createFakeDpapi();
    expect(await runInit(deps, { dpapi })).toBe(0);
    expect(await runInit(deps, { dpapi })).toBe(0);
    expect(tty.written.join('')).toContain('already has a key');
    expect(tty.written.join('')).not.toContain(INIT_MESSAGES.protectHint);
  });
});
