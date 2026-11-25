import { issueBinding } from '@trick-or-trust/seal';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { encodeBindPayload } from '../wire/index.js';
import { bindMessages } from './bind-messages.js';

const qrInputs: string[] = [];
vi.mock('qrcode', async (importOriginal) => {
  const original = await importOriginal<{ default: { toString: (...a: unknown[]) => Promise<string> } }>();
  return {
    default: {
      ...original.default,
      toString: (text: string, ...rest: unknown[]) => {
        qrInputs.push(text);
        return original.default.toString(text, ...rest);
      },
    },
  };
});
import { printKeyFileV2 } from '../core/key-file.js';
import { AGENT_KEY_FILE, BINDING_FILE } from '../keystore.js';
import {
  agentKey,
  attackerKey,
  createFakeDpapi,
  createFakeTty,
  createTestWorld,
  ownerKey,
  type FakeTtyOptions,
  type NetStep,
} from '../testing/index.js';
import { BIND_CONFIRM_TIMEOUT_MS, BIND_TIMEOUT_MS, runBind, type BindOptions } from './bind.js';

const STORE = '/home/tester/.trick-or-trust/agent';
const RELAY = 'https://relay.example';
const OFFER_ID = 'o'.repeat(43);
const DAY = 86_400_000;

let owner: Awaited<ReturnType<typeof ownerKey>>;
let agent: Awaited<ReturnType<typeof agentKey>>;
let other: Awaited<ReturnType<typeof attackerKey>>;

beforeAll(async () => {
  owner = await ownerKey();
  agent = await agentKey();
  other = await attackerKey();
});

async function credentialFor(world: ReturnType<typeof createTestWorld>, subject: string): Promise<string> {
  const now = world.clock.now();
  const r = await issueBinding({ ownerKey: owner.signer, agentDid: subject, expiresAt: now + 30 * DAY }, { clock: () => now });
  if (!r.ok) throw new Error('issue failed');
  return r.value.credential;
}

interface Setup {
  world: ReturnType<typeof createTestWorld>;
  tty: ReturnType<typeof createFakeTty>;
  options: BindOptions;
  run: () => Promise<0 | 1>;
  bindingPath: string;
}

async function setup(opts: {
  tty?: FakeTtyOptions;
  owner?: string | undefined;
  credential?: string | ((world: ReturnType<typeof createTestWorld>) => Promise<string>);
  poll?: NetStep[];
  post?: NetStep;
}): Promise<Setup> {
  const world = createTestWorld();
  world.fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }), 0o600);
  const cred =
    typeof opts.credential === 'function'
      ? await opts.credential(world)
      : (opts.credential ?? (await credentialFor(world, agent.did)));
  world.net.script(`${RELAY}/v1/bindings/`, opts.poll ?? [{ status: 204 }, { status: 200, body: JSON.stringify({ credential: cred }) }], 'GET');
  world.net.script(`${RELAY}/v1/bindings`, opts.post ?? { status: 201, body: JSON.stringify({ id: OFFER_ID }) }, 'POST');
  const tty = createFakeTty(opts.tty);
  const options: BindOptions = { relayOrigin: RELAY, storeDir: STORE, owner: opts.owner };
  return {
    world,
    tty,
    options,
    bindingPath: `${STORE}/${BINDING_FILE}`,
    run: () => runBind({ ...world.deps, tty }, options),
  };
}

describe('runBind', () => {
  it('posts the offer, shows QR and text, polls with the pairing header and stores with --owner', async () => {
    const s = await setup({ owner: owner.did });
    expect(await s.run()).toBe(0);

    const post = s.world.net.requests[0]!;
    expect(post.method).toBe('POST');
    const body = JSON.parse(post.body ?? '{}') as { agentDid: string; pairingCode: string };
    expect(body.agentDid).toBe(agent.did);
    expect(body.pairingCode).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const polls = s.world.net.requests.filter((r) => r.method === 'GET');
    expect(polls).toHaveLength(2);
    for (const p of polls) {
      expect(p.url).toBe(`${RELAY}/v1/bindings/${OFFER_ID}/credential`);
      expect(p.headers?.['x-pairing-code']).toBe(body.pairingCode);
    }
    expect(s.world.clock.sleeps).toContain(2000);

    const out = s.tty.written.join('');
    expect(out).not.toContain(body.pairingCode);
    expect(out).toMatch(/Owner fingerprint: ([0-9A-F]{4}-){3}[0-9A-F]{4}/);
    expect(s.tty.prompts).toHaveLength(0);

    const stored = JSON.parse(s.world.fs.read(s.bindingPath) ?? '{}') as { v: number; credential: string };
    expect(stored.v).toBe(1);
    expect(stored.credential.length).toBeGreaterThan(0);
    expect(s.world.fs.modeOf(s.bindingPath)).toBe(0o600);
    expect(s.tty.written.join('')).toContain('Binding stored');
  });

  it('prints the fallback as one line equal to the QR input, with the Agent fingerprint on its own line', async () => {
    qrInputs.length = 0;
    const s = await setup({ owner: owner.did });
    expect(await s.run()).toBe(0);
    const expected = encodeBindPayload({ did: agent.did, relay: RELAY, id: OFFER_ID });
    expect(qrInputs).toEqual([expected]);

    const lines = s.tty.written.join('').split('\n');
    const at = lines.indexOf(bindMessages.scanFallback);
    expect(at).toBeGreaterThan(-1);
    expect(lines[at + 1]).toBe(expected);
    expect(lines.filter((l) => l === expected)).toHaveLength(1);

    const agentFp = lines.filter((l) => l.startsWith('Agent fingerprint:'));
    expect(agentFp).toHaveLength(1);
    expect(agentFp[0]).toMatch(/^Agent fingerprint: ([0-9A-F]{4}-){3}[0-9A-F]{4}$/);
    expect(lines.filter((l) => l.startsWith('Owner fingerprint:'))).toHaveLength(1);
    expect(lines.some((l) => /^(DID|Relay|Offer):/.test(l))).toBe(false);
  });

  it('posts no offer when the Agent fingerprint cannot be computed', async () => {
    const s = await setup({ owner: owner.did });
    s.world.fs.seedFile(
      `${STORE}/${AGENT_KEY_FILE}`,
      JSON.stringify({ v: 1, privateJwk: { ...agent.privateJwk, x: '!' } }),
      0o600,
    );
    expect(await s.run()).toBe(1);
    expect(s.world.net.requests).toHaveLength(0);
    expect(s.tty.written).toHaveLength(0);
    expect(s.tty.errors.join('')).toContain(bindMessages.keyUnreadable);
  });

  it('stores after the user types y without --owner', async () => {
    const s = await setup({ tty: { lines: ['Y'] } });
    expect(await s.run()).toBe(0);
    expect(s.tty.prompts).toHaveLength(1);
    expect(s.world.fs.read(s.bindingPath)).toBeDefined();
  });

  it.each([['n'], ['yes'], [''], [undefined]])('discards when the answer is %j', async (answer) => {
    const s = await setup({ tty: { lines: [answer] } });
    expect(await s.run()).toBe(1);
    expect(s.world.fs.read(s.bindingPath)).toBeUndefined();
    expect(s.tty.errors.join('')).toContain('not confirmed');
  });

  it('discards when no answer arrives within 60 s', async () => {
    const s = await setup({ tty: { lines: [] } });
    const before = s.world.clock.now();
    expect(await s.run()).toBe(1);
    expect(s.world.clock.sleeps).toContain(BIND_CONFIRM_TIMEOUT_MS);
    expect(s.world.clock.now() - before).toBeGreaterThanOrEqual(BIND_CONFIRM_TIMEOUT_MS);
    expect(s.world.fs.read(s.bindingPath)).toBeUndefined();
  });

  it('discards in a non-interactive run without --owner', async () => {
    const s = await setup({ tty: { interactive: false } });
    expect(await s.run()).toBe(1);
    expect(s.tty.errors.join('')).toContain('--owner');
    expect(s.world.fs.read(s.bindingPath)).toBeUndefined();
  });

  it('rejects an invalid --owner before any network call', async () => {
    const s = await setup({ owner: 'did:web:example.com' });
    expect(await s.run()).toBe(1);
    expect(s.world.net.requests).toHaveLength(0);
    expect(s.tty.written).toHaveLength(0);
    expect(s.tty.errors.join('')).toContain('--owner');
  });

  it.each(['C616-3C8C-EBF1-E354', 'c616-3c8c-ebf1-e354', '  C616-3C8C-EBF1-E354 '])(
    'prints the fingerprint hint for --owner %j, with no network call',
    async (value) => {
      const s = await setup({ owner: value });
      expect(await s.run()).toBe(1);
      expect(s.world.net.requests).toHaveLength(0);
      expect(s.tty.errors.join('')).toContain(bindMessages.ownerIsFingerprint);
      expect(s.tty.errors.join('')).not.toContain(bindMessages.ownerInvalid);
    },
  );

  it('keeps ownerInvalid for a non-fingerprint invalid value', async () => {
    const s = await setup({ owner: 'nonsense' });
    expect(await s.run()).toBe(1);
    expect(s.tty.errors.join('')).toContain(bindMessages.ownerInvalid);
    expect(s.tty.errors.join('')).not.toContain(bindMessages.ownerIsFingerprint);
  });

  it('prints both fingerprints and stores nothing when the Owner differs from the pin', async () => {
    const s = await setup({ owner: other.did });
    expect(await s.run()).toBe(1);
    const err = s.tty.errors.join('');
    expect(err).toContain('Pinned Owner fingerprint');
    expect(err).toContain('Received Owner fingerprint');
    expect(s.world.fs.read(s.bindingPath)).toBeUndefined();
  });

  it('discards a credential issued for another agent key', async () => {
    const s = await setup({ owner: owner.did, credential: (w) => credentialFor(w, other.did) });
    expect(await s.run()).toBe(1);
    expect(s.world.fs.read(s.bindingPath)).toBeUndefined();
  });

  it('discards a credential that fails verifyBinding', async () => {
    const s = await setup({ owner: owner.did, credential: 'not-a-credential' });
    expect(await s.run()).toBe(1);
    expect(s.tty.errors.join('')).toContain('rejected');
    expect(s.world.fs.read(s.bindingPath)).toBeUndefined();
  });

  it('renders no QR and stores nothing when the Relay rejects the offer', async () => {
    const s = await setup({ owner: owner.did, post: { status: 503 } });
    expect(await s.run()).toBe(1);
    expect(s.tty.written).toHaveLength(0);
    expect(s.tty.errors.join('')).toContain('could not be posted');
    expect(s.world.fs.read(s.bindingPath)).toBeUndefined();
  });

  it('renders no QR when the Relay is unreachable', async () => {
    const s = await setup({ owner: owner.did, post: { drop: 'connect' } });
    expect(await s.run()).toBe(1);
    expect(s.tty.written).toHaveLength(0);
  });

  it('times out 300 s after the offer was posted', async () => {
    const s = await setup({ owner: owner.did, poll: [{ status: 204 }] });
    const before = s.world.clock.now();
    expect(await s.run()).toBe(1);
    expect(s.world.clock.now() - before).toBe(BIND_TIMEOUT_MS);
    expect(s.tty.errors.join('')).toContain('timed out');
    expect(s.world.fs.read(s.bindingPath)).toBeUndefined();
  });

  it('fails before any network call when the agent key file is invalid', async () => {
    const s = await setup({ owner: owner.did });
    s.world.fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, 'garbage', 0o600);
    expect(await s.run()).toBe(1);
    expect(s.world.net.requests).toHaveLength(0);
  });
});

describe('runBind with a protected (v2) key', () => {
  const WIN_STORE = 'C:\\s';

  async function v2World(post: NetStep = { status: 500, body: '{}' }) {
    const world = createTestWorld({ fs: { platform: 'win32' } });
    const dpapi = createFakeDpapi();
    const blob = await dpapi.protect(Buffer.from(JSON.stringify(agent.privateJwk), 'utf8').toString('base64'));
    if (!blob.ok) throw new Error('fake protect failed');
    world.fs.seedFile(
      `${WIN_STORE}\\${AGENT_KEY_FILE}`,
      printKeyFileV2({ v: 2, protection: 'dpapi', did: agent.did, publicJwk: agent.publicJwk, blob: blob.value }),
    );
    world.net.script(`${RELAY}/v1/bindings`, post, 'POST');
    const tty = createFakeTty();
    return { world, dpapi, tty };
  }

  it('reads the key through the Dpapi and reaches the offer post', async () => {
    const { world, dpapi, tty } = await v2World();
    await runBind({ ...world.deps, tty }, { relayOrigin: RELAY, storeDir: WIN_STORE, owner: owner.did, dpapi });
    expect(world.net.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
    expect(tty.errors.join('')).not.toContain(bindMessages.keyMissing);
    expect(tty.errors.join('')).not.toContain(bindMessages.keyUndecryptable);
  });

  it('prints keyUndecryptable, not the init instruction, without a Dpapi and a runner', async () => {
    const { world, tty } = await v2World();
    expect(await runBind({ ...world.deps, tty }, { relayOrigin: RELAY, storeDir: WIN_STORE, owner: owner.did })).toBe(1);
    const err = tty.errors.join('');
    expect(err).toContain(bindMessages.keyUndecryptable);
    expect(err).not.toContain('Run "ttt-agent init"');
    expect(world.net.requests).toHaveLength(0);
  });

  it('prints keyUndecryptable when the Dpapi fails', async () => {
    const { world, dpapi, tty } = await v2World();
    dpapi.failWith('dpapi_failed');
    expect(await runBind({ ...world.deps, tty }, { relayOrigin: RELAY, storeDir: WIN_STORE, owner: owner.did, dpapi })).toBe(1);
    expect(tty.errors.join('')).toContain(bindMessages.keyUndecryptable);
    expect(world.net.requests).toHaveLength(0);
  });

  it('points to init when the key file is missing', async () => {
    const world = createTestWorld();
    const tty = createFakeTty();
    expect(await runBind({ ...world.deps, tty }, { relayOrigin: RELAY, storeDir: STORE, owner: owner.did })).toBe(1);
    expect(tty.errors.join('')).toContain(bindMessages.keyMissing);
    expect(tty.errors.join('')).toContain('Run "ttt-agent init"');
  });

  it('has an undecryptable message that does not suggest running init', () => {
    expect(bindMessages.keyUndecryptable).not.toContain('Run "ttt-agent init"');
    expect(bindMessages.keyUndecryptable).toContain('Do not run');
    expect(bindMessages.keyUndecryptable.length).toBeLessThanOrEqual(120);
  });
});
