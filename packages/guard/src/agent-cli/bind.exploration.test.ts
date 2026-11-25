// Bug condition exploration for H33 and H32 (task 1 of guard-retry-key-bind-fixes).
// These tests encode the EXPECTED behavior and are meant to FAIL on unfixed code.
// Validates: Requirements 1.4, 1.6, 1.7 (defect), 2.4, 2.6, 2.7 (expected)
import { beforeAll, describe, expect, it } from 'vitest';
import { printKeyFileV2 } from '../core/key-file.js';
import { AGENT_KEY_FILE, readAgentIdentity } from '../keystore.js';
import { agentKey, createFakeDpapi, createFakeTty, createTestWorld } from '../testing/index.js';
import { bindMessages } from './bind-messages.js';
import { runBind } from './bind.js';

const STORE = 'C:\\s';
const RELAY = 'https://relay.example';

let agent: Awaited<ReturnType<typeof agentKey>>;
beforeAll(async () => {
  agent = await agentKey();
});

async function v2Text(dpapi: ReturnType<typeof createFakeDpapi>): Promise<string> {
  const plain = Buffer.from(JSON.stringify(agent.privateJwk), 'utf8').toString('base64');
  const blob = await dpapi.protect(plain);
  if (!blob.ok) throw new Error('fake protect failed');
  return printKeyFileV2({ v: 2, protection: 'dpapi', did: agent.did, publicJwk: agent.publicJwk, blob: blob.value });
}

describe('H33 exploration: bind reads a protected (v2) key', () => {
  it('reaches the offer post instead of printing keyMissing', async () => {
    const world = createTestWorld({ fs: { platform: 'win32' } });
    const dpapi = createFakeDpapi();
    world.fs.seedFile(`${STORE}\\${AGENT_KEY_FILE}`, await v2Text(dpapi));
    world.net.script(`${RELAY}/v1/bindings`, { status: 500, body: '{}' }, 'POST');
    const tty = createFakeTty();
    // `dpapi` is the test seam the fix adds to BindOptions; unfixed code ignores it.
    const options = { relayOrigin: RELAY, storeDir: STORE, dpapi } as Parameters<typeof runBind>[1];
    await runBind({ ...world.deps, tty }, options);
    const errors = tty.errors.join('');
    expect(errors).not.toContain(bindMessages.keyMissing);
    expect(world.net.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
  });
});

describe('H33 exploration: keystore tells missing from undecryptable', () => {
  it('returns undecryptable for a v2 file whose Dpapi fails', async () => {
    const world = createTestWorld({ fs: { platform: 'win32' } });
    const dpapi = createFakeDpapi();
    world.fs.seedFile(`${STORE}\\${AGENT_KEY_FILE}`, await v2Text(dpapi));
    dpapi.failWith('dpapi_failed');
    const r = await readAgentIdentity(world.fs, STORE, dpapi);
    expect(r).toEqual({ ok: false, reason: 'undecryptable' });
  });

  it('returns missing for an absent key file', async () => {
    const world = createTestWorld({ fs: { platform: 'win32' } });
    const r = await readAgentIdentity(world.fs, STORE, createFakeDpapi());
    expect(r).toEqual({ ok: false, reason: 'missing' });
  });
});

describe('H32 exploration: --owner given a fingerprint', () => {
  it('prints the fingerprint hint, exits 1 and makes no network call', async () => {
    const world = createTestWorld();
    const tty = createFakeTty();
    const code = await runBind(
      { ...world.deps, tty },
      { relayOrigin: RELAY, storeDir: '/s', owner: 'C616-3C8C-EBF1-E354' },
    );
    expect(code).toBe(1);
    expect(tty.errors.join('')).toContain('This looks like a fingerprint');
    expect(world.net.requests).toHaveLength(0);
  });
});
