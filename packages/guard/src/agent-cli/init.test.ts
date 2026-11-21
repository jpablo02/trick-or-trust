import { issueBinding, jwkToDid } from '@trick-or-trust/seal';
import { beforeAll, describe, expect, it } from 'vitest';
import { AGENT_KEY_FILE, BINDING_FILE } from '../keystore.js';
import {
  agentKey,
  createFakeProcess,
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
    expect(await runInit(deps)).toBe(0);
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
