// Preservation (task 2 of guard-retry-key-bind-fixes): `bind` with a v1 key, and `status` on v1 and v2 keys,
// behave as today. Passes on unfixed code and must keep passing after the fix.
// **Validates: Requirements 3.5, 3.6, 3.7**
import { issueBinding } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { printKeyFileV2 } from '../core/key-file.js';
import { AGENT_KEY_FILE, BINDING_FILE } from '../keystore.js';
import {
  agentKey,
  createFakeDpapi,
  createFakeProcess,
  createFakeRunner,
  createFakeTty,
  createMemoryFs,
  createTestWorld,
  createVirtualClock,
  ownerKey,
} from '../testing/index.js';
import { bindMessages as m } from './bind-messages.js';
import { runBind } from './bind.js';
import type { AgentCliDeps } from './init.js';
import { STATUS_MESSAGES } from './init-messages.js';
import { runStatus } from './status.js';

const STORE = '/home/tester/.trick-or-trust/agent';
const RELAY = 'https://relay.example';
const OFFER_ID = 'o'.repeat(43);
const DAY = 86_400_000;

let owner: Awaited<ReturnType<typeof ownerKey>>;
let agent: Awaited<ReturnType<typeof agentKey>>;
beforeAll(async () => {
  owner = await ownerKey();
  agent = await agentKey();
});

const seedV1 = (world: ReturnType<typeof createTestWorld>): void =>
  world.fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }), 0o600);

async function credentialFor(now: number): Promise<string> {
  const r = await issueBinding(
    { ownerKey: owner.signer, agentDid: agent.did, expiresAt: now + 30 * DAY },
    { clock: () => now },
  );
  if (!r.ok) throw new Error(`issue failed: ${r.reason}`);
  return r.value.credential;
}

// Strings that are neither a did:jwk nor fingerprint-shaped (no XXXX-XXXX-XXXX-XXXX pattern).
const arbNonsense = fc
  .stringMatching(/^[a-z ]{1,20}$/)
  .filter((s) => !s.startsWith('did:'));

describe('bind with a v1 key: unchanged', () => {
  it('an invalid, non-fingerprint --owner prints ownerInvalid, exits 1, posts nothing and reads nothing', async () => {
    await fc.assert(
      fc.asyncProperty(arbNonsense, async (owner) => {
        const world = createTestWorld();
        seedV1(world);
        const tty = createFakeTty();
        const code = await runBind({ ...world.deps, tty }, { relayOrigin: RELAY, storeDir: STORE, owner });
        expect(code).toBe(1);
        expect(tty.errors.join('')).toContain(m.ownerInvalid);
        expect(tty.written).toHaveLength(0);
        expect(world.net.requests).toHaveLength(0);
      }),
      { numRuns: 50 },
    );
  });

  it('a missing key file prints keyMissing and exits 1 before any network call', async () => {
    const world = createTestWorld();
    const tty = createFakeTty();
    const code = await runBind({ ...world.deps, tty }, { relayOrigin: RELAY, storeDir: STORE });
    expect(code).toBe(1);
    expect(tty.errors.join('')).toContain(m.keyMissing);
    expect(world.net.requests).toHaveLength(0);
  });

  it('a valid --owner pins the Owner: QR, fingerprints, binding stored, exit 0, no prompt', async () => {
    const world = createTestWorld();
    seedV1(world);
    const credential = await credentialFor(world.clock.now());
    world.net.script(`${RELAY}/v1/bindings/`, { status: 200, body: JSON.stringify({ credential }) }, 'GET');
    world.net.script(`${RELAY}/v1/bindings`, { status: 201, body: JSON.stringify({ id: OFFER_ID }) }, 'POST');
    const tty = createFakeTty({ interactive: true, lines: [] });
    const code = await runBind({ ...world.deps, tty }, { relayOrigin: RELAY, storeDir: STORE, owner: owner.did });
    expect(code, tty.errors.join('')).toBe(0);
    const out = tty.written.join('');
    expect(out).toContain(m.scanIntro);
    expect(out).toContain(m.scanFallback);
    expect(out).toContain('Agent fingerprint: ');
    expect(out).toContain('Owner fingerprint: ');
    expect(out).toContain('Binding stored.');
    const post = world.net.requests.find((r) => r.method === 'POST');
    expect(JSON.parse(post?.body ?? '{}')).toMatchObject({ agentDid: agent.did });
    expect(typeof (JSON.parse(post?.body ?? '{}') as { pairingCode?: unknown }).pairingCode).toBe('string');
    expect(JSON.parse(world.fs.read(`${STORE}/${BINDING_FILE}`) ?? '{}')).toMatchObject({ credential });
  });

  it('an omitted --owner asks for confirmation: `y` stores, no terminal refuses with needOwnerFlag', async () => {
    const world = createTestWorld();
    seedV1(world);
    const credential = await credentialFor(world.clock.now());
    world.net.script(`${RELAY}/v1/bindings/`, { status: 200, body: JSON.stringify({ credential }) }, 'GET');
    world.net.script(`${RELAY}/v1/bindings`, { status: 201, body: JSON.stringify({ id: OFFER_ID }) }, 'POST');
    const yes = createFakeTty({ interactive: true, lines: ['y'] });
    expect(await runBind({ ...world.deps, tty: yes }, { relayOrigin: RELAY, storeDir: STORE })).toBe(0);
    expect(world.fs.read(`${STORE}/${BINDING_FILE}`)).toBeDefined();

    const world2 = createTestWorld();
    seedV1(world2);
    world2.net.script(`${RELAY}/v1/bindings/`, { status: 200, body: JSON.stringify({ credential }) }, 'GET');
    world2.net.script(`${RELAY}/v1/bindings`, { status: 201, body: JSON.stringify({ id: OFFER_ID }) }, 'POST');
    const none = createFakeTty({ interactive: false });
    expect(await runBind({ ...world2.deps, tty: none }, { relayOrigin: RELAY, storeDir: STORE })).toBe(1);
    expect(none.errors.join('')).toContain(m.needOwnerFlag);
    expect(world2.fs.read(`${STORE}/${BINDING_FILE}`)).toBeUndefined();
  });
});

describe('status reads v1 and v2 keys (v2 with a working Dpapi) as today', () => {
  function statusDeps(platform: 'win32' | 'posix'): { deps: AgentCliDeps; tty: ReturnType<typeof createFakeTty>; fs: ReturnType<typeof createMemoryFs> } {
    const fs = createMemoryFs({ platform });
    const tty = createFakeTty();
    const env = { SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\Users\\tester', HOME: '/home/tester', TTT_AGENT_STORE: STORE };
    const deps: AgentCliDeps = {
      fs,
      tty,
      runner: createFakeRunner(() => ({ code: 0, stdout: '', timedOut: false })),
      clock: createVirtualClock(1_700_000_000_000, false),
      proc: createFakeProcess({ env }),
    };
    return { deps, tty, fs };
  }

  it('v1: prints the agent DID and a missing-binding line, exit 0', async () => {
    const { deps, tty, fs } = statusDeps('posix');
    fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }), 0o600);
    expect(await runStatus(deps)).toBe(0);
    const out = tty.written.join('');
    expect(out).toContain(agent.did);
    expect(out).toContain(STATUS_MESSAGES.noBinding);
  });

  it('v2 with a working Dpapi: prints the agent DID, exit 0', async () => {
    const { deps, tty, fs } = statusDeps('win32');
    const dpapi = createFakeDpapi();
    const plain = Buffer.from(JSON.stringify(agent.privateJwk), 'utf8').toString('base64');
    const blob = await dpapi.protect(plain);
    if (!blob.ok) throw new Error('protect failed');
    fs.seedFile(
      `${STORE}/${AGENT_KEY_FILE}`,
      printKeyFileV2({ v: 2, protection: 'dpapi', did: agent.did, publicJwk: agent.publicJwk, blob: blob.value }),
      0o600,
    );
    expect(await runStatus(deps, { dpapi })).toBe(0);
    expect(tty.written.join('')).toContain(agent.did);
  });

  it('no key file: exit 1 with a message that points to init', async () => {
    const { deps, tty } = statusDeps('posix');
    expect(await runStatus(deps)).toBe(1);
    expect(tty.errors.join('')).toContain('init');
  });
});
