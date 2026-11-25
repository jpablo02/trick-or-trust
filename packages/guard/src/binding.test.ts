import { issueBinding, serializeRevocationList, revoke, emptyRevocationList } from '@trick-or-trust/seal';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadBinding } from './binding.js';
import { printKeyFileV2 } from './core/key-file.js';
import { AGENT_KEY_FILE, BINDING_FILE, resolveStoreDir } from './keystore.js';
import {
  agentKey,
  attackerKey,
  createFakeDpapi,
  createMemoryFs,
  createVirtualClock,
  ownerKey,
  type MemoryFs,
} from './testing/index.js';

const STORE = '/home/tester/.trick-or-trust/agent';
const DAY = 86_400_000;

let owner: Awaited<ReturnType<typeof ownerKey>>;
let agent: Awaited<ReturnType<typeof agentKey>>;
let other: Awaited<ReturnType<typeof attackerKey>>;

beforeAll(async () => {
  owner = await ownerKey();
  agent = await agentKey();
  other = await attackerKey();
});

const keyFile = (jwk: unknown): string => JSON.stringify({ v: 1, privateJwk: jwk });
const bindingFile = (credential: string): string => JSON.stringify({ v: 1, credential });

async function issue(subject: string, ttl = 10 * DAY, signer = owner.signer, now = 1_700_000_000_000) {
  const r = await issueBinding(
    { ownerKey: signer, agentDid: subject, expiresAt: now + ttl },
    { clock: () => now },
  );
  if (!r.ok) throw new Error('issue failed');
  return r.value;
}

function setup(): { fs: MemoryFs; clock: ReturnType<typeof createVirtualClock> } {
  const fs = createMemoryFs();
  fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, keyFile(agent.privateJwk), 0o600);
  // No auto-advance: real crypto runs on the thread pool, and an idle loop would fire the 5 s timer.
  return { fs, clock: createVirtualClock(1_700_000_000_000, false) };
}

describe('resolveStoreDir', () => {
  it('defaults to ~/.trick-or-trust/agent and honours the override', () => {
    const fs = createMemoryFs();
    expect(resolveStoreDir(fs)).toBe(STORE);
    expect(resolveStoreDir(fs, '/custom')).toBe('/custom');
    const win = createMemoryFs({ platform: 'win32' });
    expect(resolveStoreDir(win)).toBe('C:\\Users\\tester\\.trick-or-trust\\agent');
  });
});

describe('loadBinding', () => {
  it('denies binding_unverifiable when verification does not finish within 5 s', async () => {
    const { fs } = setup();
    fs.seedFile(`${STORE}/${BINDING_FILE}`, bindingFile((await issue(agent.did)).credential));
    // A clock whose sleep resolves at once models "5 s elapsed before the Seal answered".
    const instant = { now: () => 1_700_000_000_000, sleep: () => Promise.resolve() };
    expect(await loadBinding({ clock: instant, fs })).toEqual({
      ok: false,
      code: 'binding_unverifiable',
    });
  });

  it('returns the Owner_Key from a valid binding', async () => {
    const { fs, clock } = setup();
    const issued = await issue(agent.did);
    fs.seedFile(`${STORE}/${BINDING_FILE}`, bindingFile(issued.credential));
    const r = await loadBinding({ clock, fs });
    expect(r).toEqual({
      ok: true,
      value: { ownerKey: owner.publicJwk, agentDid: agent.did, bindingId: issued.id },
    });
  });

  it('reads from TTT_AGENT_STORE override', async () => {
    const { fs, clock } = setup();
    fs.seedFile(`/alt/${AGENT_KEY_FILE}`, keyFile(agent.privateJwk));
    fs.seedFile(`/alt/${BINDING_FILE}`, bindingFile((await issue(agent.did)).credential));
    expect((await loadBinding({ clock, fs, agentStore: '/alt' })).ok).toBe(true);
  });

  it('denies key_store_unreadable when the key file is absent, malformed or unreadable', async () => {
    const { fs, clock } = setup();
    fs.seedFile(`${STORE}/${BINDING_FILE}`, bindingFile((await issue(agent.did)).credential));
    fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, '{not json');
    expect(await loadBinding({ clock, fs })).toEqual({ ok: false, code: 'key_store_unreadable' });
    fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, keyFile({ ...agent.publicJwk }));
    expect(await loadBinding({ clock, fs })).toEqual({ ok: false, code: 'key_store_unreadable' });
    fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, keyFile(agent.privateJwk));
    fs.fail('readFile');
    expect(await loadBinding({ clock, fs })).toEqual({ ok: false, code: 'key_store_unreadable' });
    expect(await loadBinding({ clock, fs: createMemoryFs() })).toEqual({
      ok: false,
      code: 'key_store_unreadable',
    });
  });

  it('denies binding_missing when binding.json does not exist', async () => {
    const { fs, clock } = setup();
    expect(await loadBinding({ clock, fs })).toEqual({ ok: false, code: 'binding_missing' });
  });

  it('denies binding_invalid for malformed binding content', async () => {
    const { fs, clock } = setup();
    for (const content of ['nope', JSON.stringify({ v: 1 }), bindingFile('garbage')]) {
      fs.seedFile(`${STORE}/${BINDING_FILE}`, content);
      expect(await loadBinding({ clock, fs })).toEqual({ ok: false, code: 'binding_invalid' });
    }
  });

  it('denies binding_invalid when expired', async () => {
    const { fs, clock } = setup();
    fs.seedFile(`${STORE}/${BINDING_FILE}`, bindingFile((await issue(agent.did, 1000)).credential));
    await clock.advance(5000);
    expect(await loadBinding({ clock, fs })).toEqual({ ok: false, code: 'binding_invalid' });
  });

  it('denies binding_invalid when the binding is for a different agent', async () => {
    const { fs, clock } = setup();
    fs.seedFile(`${STORE}/${BINDING_FILE}`, bindingFile((await issue(other.did)).credential));
    expect(await loadBinding({ clock, fs })).toEqual({ ok: false, code: 'binding_invalid' });
  });

  it('denies binding_invalid when the key file holds a different key than the binding', async () => {
    const { fs, clock } = setup();
    fs.seedFile(`${STORE}/${AGENT_KEY_FILE}`, keyFile(other.privateJwk));
    fs.seedFile(`${STORE}/${BINDING_FILE}`, bindingFile((await issue(agent.did)).credential));
    expect(await loadBinding({ clock, fs })).toEqual({ ok: false, code: 'binding_invalid' });
  });

  describe('revocation list', () => {
    it('denies binding_invalid when the binding id is listed', async () => {
      const { fs, clock } = setup();
      const issued = await issue(agent.did);
      fs.seedFile(`${STORE}/${BINDING_FILE}`, bindingFile(issued.credential));
      const list = revoke(emptyRevocationList(), issued.id);
      if (!list.ok) throw new Error('revoke failed');
      fs.seedFile('/rev.json', serializeRevocationList(list.value));
      expect(await loadBinding({ clock, fs, revocationsPath: '/rev.json' })).toEqual({
        ok: false,
        code: 'binding_invalid',
      });
    });

    it('accepts a list that does not contain the id', async () => {
      const { fs, clock } = setup();
      fs.seedFile(`${STORE}/${BINDING_FILE}`, bindingFile((await issue(agent.did)).credential));
      fs.seedFile('/rev.json', serializeRevocationList(emptyRevocationList()));
      expect((await loadBinding({ clock, fs, revocationsPath: '/rev.json' })).ok).toBe(true);
    });

    it('denies revocation_unreadable for a missing or malformed configured list', async () => {
      const { fs, clock } = setup();
      fs.seedFile(`${STORE}/${BINDING_FILE}`, bindingFile((await issue(agent.did)).credential));
      expect(await loadBinding({ clock, fs, revocationsPath: '/absent.json' })).toEqual({
        ok: false,
        code: 'revocation_unreadable',
      });
      fs.seedFile('/rev.json', 'not json');
      expect(await loadBinding({ clock, fs, revocationsPath: '/rev.json' })).toEqual({
        ok: false,
        code: 'revocation_unreadable',
      });
    });
  });
});

describe('loadBinding with a protected (v2) key', () => {
  const WIN = 'C:\\Users\\tester\\.trick-or-trust\\agent';
  async function winSetup(dpapi: ReturnType<typeof createFakeDpapi>) {
    const fs = createMemoryFs({ platform: 'win32' });
    const blob = await dpapi.protect(Buffer.from(JSON.stringify(agent.privateJwk), 'utf8').toString('base64'));
    if (!blob.ok) throw new Error('fake protect failed');
    fs.seedFile(
      `${WIN}\\${AGENT_KEY_FILE}`,
      printKeyFileV2({ v: 2, protection: 'dpapi', did: agent.did, publicJwk: agent.publicJwk, blob: blob.value }),
    );
    const issued = await issue(agent.did);
    fs.seedFile(`${WIN}\\${BINDING_FILE}`, bindingFile(issued.credential));
    return { fs, issued };
  }
  const clock = createVirtualClock(1_700_000_000_000, false);

  it('loads the binding when the Dpapi works', async () => {
    const dpapi = createFakeDpapi();
    const { fs, issued } = await winSetup(dpapi);
    expect(await loadBinding({ clock, fs, dpapi })).toEqual({
      ok: true,
      value: { ownerKey: owner.publicJwk, agentDid: agent.did, bindingId: issued.id },
    });
  });

  it('fails closed with key_store_unreadable when the key cannot be decrypted', async () => {
    const dpapi = createFakeDpapi();
    const { fs } = await winSetup(dpapi);
    dpapi.failWith('dpapi_failed');
    expect(await loadBinding({ clock, fs, dpapi })).toEqual({ ok: false, code: 'key_store_unreadable' });
    expect(await loadBinding({ clock, fs })).toEqual({ ok: false, code: 'key_store_unreadable' });
  });
});
