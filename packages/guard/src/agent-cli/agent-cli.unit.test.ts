// Agent_CLI unit tests for edges the per-command tests do not pin down.
// Covers Requirements 15.7, 15.9, 16.2, 16.3, 16.4, 16.15, 16.16, 16.17.
import { issueBinding } from '@trick-or-trust/seal';
import { beforeAll, describe, expect, it } from 'vitest';
import { AGENT_KEY_FILE, BINDING_FILE } from '../keystore.js';
import {
  agentKey,
  createFakeProcess,
  createFakeTty,
  createMemoryFs,
  createTestWorld,
  createVirtualClock,
  FsError,
  ownerKey,
} from '../testing/index.js';
import { bindMessages } from './bind-messages.js';
import { BIND_POLL_INTERVAL_MS, BIND_TIMEOUT_MS, runBind } from './bind.js';
import { runInit, type AgentCliDeps } from './init.js';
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

function bindWorld() {
  const world = createTestWorld();
  world.fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }), 0o600);
  world.net.script(`${RELAY}/v1/bindings`, { status: 201, body: JSON.stringify({ id: OFFER_ID }) }, 'POST');
  const tty = createFakeTty();
  const run = () => runBind({ ...world.deps, tty }, { relayOrigin: RELAY, storeDir: STORE, owner: owner.did });
  return { world, tty, run };
}

async function validCredential(now: number): Promise<string> {
  const r = await issueBinding(
    { ownerKey: owner.signer, agentDid: agent.did, expiresAt: now + 30 * DAY },
    { clock: () => now },
  );
  if (!r.ok) throw new Error('issue failed');
  return r.value.credential;
}

describe('bind polling (16.4, 16.15)', () => {
  it('polls every 2 seconds and gives up exactly 300 seconds after the offer', async () => {
    const { world, run } = bindWorld();
    const stamps: number[] = [];
    world.net.script(
      `${RELAY}/v1/bindings/`,
      {
        handler: () => {
          stamps.push(world.clock.now());
          return { status: 204 };
        },
      },
      'GET',
    );
    const start = world.clock.now();
    expect(await run()).toBe(1);
    expect(BIND_POLL_INTERVAL_MS).toBe(2000);
    expect(BIND_TIMEOUT_MS).toBe(300_000);
    expect(stamps[0]).toBe(start);
    for (let i = 1; i < stamps.length; i++) expect(stamps[i]! - stamps[i - 1]!).toBe(2000);
    expect(stamps).toHaveLength(150);
    expect(world.clock.now() - start).toBe(300_000);
  });

  it('keeps polling through transport errors and non-200 answers', async () => {
    const { world, tty, run } = bindWorld();
    const cred = await validCredential(world.clock.now());
    world.net.script(
      `${RELAY}/v1/bindings/`,
      [{ drop: 'connect' }, { status: 500 }, { status: 200, body: JSON.stringify({ credential: cred }) }],
      'GET',
    );
    expect(await run()).toBe(0);
    expect(world.net.requests.filter((r) => r.method === 'GET')).toHaveLength(3);
    expect(tty.written.join('')).toContain('Binding stored');
  });

  it('timeout message says no binding was stored and the file is absent', async () => {
    const { world, tty, run } = bindWorld();
    world.net.script(`${RELAY}/v1/bindings/`, { status: 204 }, 'GET');
    expect(await run()).toBe(1);
    expect(tty.errors.join('')).toContain(bindMessages.timedOut);
    expect(world.fs.read(`${STORE}/${BINDING_FILE}`)).toBeUndefined();
  });
});

describe('bind QR and text fallback (16.2, 16.3)', () => {
  it('prints a non-empty QR block, then the same values as plain text, before polling', async () => {
    const { world, tty, run } = bindWorld();
    const cred = await validCredential(world.clock.now());
    world.net.script(`${RELAY}/v1/bindings/`, { status: 200, body: JSON.stringify({ credential: cred }) }, 'GET');
    expect(await run()).toBe(0);
    const first = tty.written[0] ?? '';
    const intro = first.indexOf(bindMessages.scanIntro);
    const fallback = first.indexOf(bindMessages.scanFallback);
    expect(intro).toBe(0);
    expect(fallback).toBeGreaterThan(intro);
    const qr = first.slice(intro + bindMessages.scanIntro.length, fallback).trim();
    expect(qr.split('\n').length).toBeGreaterThan(5);
    expect(qr).toMatch(/[▀▄█]/u);
    const text = first.slice(fallback);
    const url = new URL(text.split('\n')[1] ?? '');
    expect(url.searchParams.get('did')).toBe(agent.did);
    expect(url.searchParams.get('relay')).toBe(RELAY);
    expect(url.searchParams.get('id')).toBe(OFFER_ID);
    expect(text).toMatch(/^Agent fingerprint: /m);
    expect(text).toContain(bindMessages.waiting);
  });

  it('renders nothing on stdout when the Relay answers 201 without a valid id', async () => {
    const world = createTestWorld();
    world.fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }), 0o600);
    world.net.script(`${RELAY}/v1/bindings`, { status: 201, body: JSON.stringify({ id: 'short' }) }, 'POST');
    const tty = createFakeTty();
    expect(await runBind({ ...world.deps, tty }, { relayOrigin: RELAY, storeDir: STORE, owner: owner.did })).toBe(1);
    expect(tty.written).toEqual([]);
    expect(tty.errors.join('')).toContain(bindMessages.offerFailed);
    expect(world.net.requests.every((r) => r.method === 'POST')).toBe(true);
  });
});

describe('bind storage failure', () => {
  it('leaves no binding file and reports it when the atomic write fails', async () => {
    const { world, tty, run } = bindWorld();
    const cred = await validCredential(world.clock.now());
    world.net.script(`${RELAY}/v1/bindings/`, { status: 200, body: JSON.stringify({ credential: cred }) }, 'GET');
    world.fs.fail('writeFileAtomic', new FsError('ENOSPC', 'x'));
    expect(await run()).toBe(1);
    expect(world.fs.read(`${STORE}/${BINDING_FILE}`)).toBeUndefined();
    expect(tty.errors.join('')).toContain(bindMessages.storeFailed);
    expect(tty.written.join('')).not.toContain('Binding stored');
  });
});

describe('init edges (15.7, 15.9)', () => {
  function initWorld(platform?: 'win32') {
    const fs = createMemoryFs(platform === undefined ? {} : { platform });
    const tty = createFakeTty();
    const deps: AgentCliDeps = { fs, tty, clock: createVirtualClock(1_700_000_000_000, false), proc: createFakeProcess({}) };
    return { fs, tty, deps };
  }

  it('leaves an existing V1 key untouched on win32 and hints at protect', async () => {
    const { fs, tty, deps } = initWorld();
    expect(await runInit(deps)).toBe(0);
    const w = initWorld('win32');
    const keyPath = 'C:\\\\Users\\\\tester\\\\.trick-or-trust\\\\agent\\\\agent-key.json';
    const v1 = fs.read('/home/tester/.trick-or-trust/agent/agent-key.json');
    expect(v1).toBeDefined();
    await w.fs.mkdirp('C:\\\\Users\\\\tester\\\\.trick-or-trust\\\\agent', 0o700);
    await w.fs.writeFileAtomic(keyPath, v1 as string, 0o600);
    expect(await runInit(w.deps)).toBe(0);
    expect(w.fs.read(keyPath)).toBe(v1);
    expect(w.tty.written.join('')).toContain('ttt-agent protect');
    expect(tty.errors).toEqual([]);
  });

  it('does not warn on non-win32 platforms', async () => {
    const { tty, deps } = initWorld();
    expect(await runInit(deps)).toBe(0);
    expect(tty.errors).toEqual([]);
  });

  it('prints the secret scalar nowhere and the directory is not created when the write fails', async () => {
    const { fs, tty, deps } = initWorld();
    fs.fail('writeFileAtomic', new FsError('EACCES', 'x'));
    expect(await runInit(deps)).toBe(1);
    expect(fs.read(`${STORE}/${AGENT_KEY_FILE}`)).toBeUndefined();
    expect(tty.written).toEqual([]);
    expect(tty.errors.join('')).toContain('EACCES');
  });
});

describe('status edges (16.16, 16.17)', () => {
  it('reports an unreadable binding file without failing', async () => {
    const world = createTestWorld({ proc: { env: { TTT_AGENT_STORE: STORE } } });
    world.fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }), 0o600);
    world.fs.seedFile(`${STORE}/${BINDING_FILE}`, 'garbage');
    const tty = createFakeTty();
    expect(await runStatus({ ...world.deps, tty })).toBe(0);
    const text = tty.written.join('');
    expect(text).toContain(agent.did);
    expect(text).not.toContain('Binding status: valid');
  });

  it('prints the private key nowhere', async () => {
    const world = createTestWorld({ proc: { env: { TTT_AGENT_STORE: STORE } } });
    world.fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }), 0o600);
    const tty = createFakeTty();
    await runStatus({ ...world.deps, tty });
    expect([...tty.written, ...tty.errors].join('')).not.toContain(agent.privateJwk.d);
  });
});
