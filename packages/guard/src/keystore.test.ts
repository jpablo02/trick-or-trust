import { beforeAll, describe, expect, it } from 'vitest';
import { printKeyFileV2 } from './core/key-file.js';
import { AGENT_KEY_FILE, BINDING_FILE, readAgentIdentity, readBindingCredential } from './keystore.js';
import { agentKey, attackerKey, createFakeDpapi, createMemoryFs, ownerKey } from './testing/index.js';

let agent: Awaited<ReturnType<typeof agentKey>>;
let other: Awaited<ReturnType<typeof attackerKey>>;
beforeAll(async () => {
  agent = await agentKey();
  other = await attackerKey();
});

describe('keystore', () => {
  it('keeps only the public part of the agent key', async () => {
    const fs = createMemoryFs();
    fs.seedFile(`/s/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }));
    const r = await readAgentIdentity(fs, '/s');
    expect(r).toEqual({ ok: true, value: { agentDid: agent.did, publicJwk: agent.publicJwk } });
    expect(JSON.stringify(r)).not.toContain(agent.privateJwk.d);
  });

  it('tells a missing key file from an unreadable and a malformed one', async () => {
    const fs = createMemoryFs();
    expect(await readAgentIdentity(fs, '/s')).toEqual({ ok: false, reason: 'missing' });
    fs.seedFile(`/s/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }));
    fs.fail('readFile');
    expect(await readAgentIdentity(fs, '/s')).toEqual({ ok: false, reason: 'unreadable' });
    const fs2 = createMemoryFs();
    fs2.seedFile(`/s/${AGENT_KEY_FILE}`, 'garbage');
    expect(await readAgentIdentity(fs2, '/s')).toEqual({ ok: false, reason: 'malformed' });
  });

  it('reports missing, unreadable and malformed binding files', async () => {
    const fs = createMemoryFs();
    expect(await readBindingCredential(fs, '/s')).toEqual({ ok: false, reason: 'missing' });
    fs.seedFile(`/s/${BINDING_FILE}`, '{"v":2,"credential":"x"}');
    expect(await readBindingCredential(fs, '/s')).toEqual({ ok: false, reason: 'malformed' });
    fs.seedFile(`/s/${BINDING_FILE}`, '{"v":1,"credential":"x"}');
    expect(await readBindingCredential(fs, '/s')).toEqual({ ok: true, value: 'x' });
    fs.fail('readFile');
    expect(await readBindingCredential(fs, '/s')).toEqual({ ok: false, reason: 'unreadable' });
  });
});

describe('keystore V2 (DPAPI)', () => {
  const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o), 'utf8').toString('base64');

  async function v2File(
    dpapi: ReturnType<typeof createFakeDpapi>,
    keyForBlob = agent,
    keyForHeader = agent,
  ): Promise<string> {
    const blob = await dpapi.protect(b64(keyForBlob.privateJwk));
    if (!blob.ok) throw new Error('fake protect failed');
    return printKeyFileV2({
      v: 2,
      protection: 'dpapi',
      did: keyForHeader.did,
      publicJwk: keyForHeader.publicJwk,
      blob: blob.value,
    });
  }

  const win = () => createMemoryFs({ platform: 'win32' });
  const path = `C:\\s\\${AGENT_KEY_FILE}`;

  it('still accepts V1 when a Dpapi is supplied and never calls it', async () => {
    const fs = win();
    const dpapi = createFakeDpapi();
    fs.seedFile(path, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }));
    expect(await readAgentIdentity(fs, 'C:\\s', dpapi)).toEqual({
      ok: true,
      value: { agentDid: agent.did, publicJwk: agent.publicJwk },
    });
    expect(dpapi.unprotectCalls).toHaveLength(0);
  });

  it('reads a V2 file through Dpapi and returns the public identity only', async () => {
    const fs = win();
    const dpapi = createFakeDpapi();
    fs.seedFile(path, await v2File(dpapi));
    const r = await readAgentIdentity(fs, 'C:\\s', dpapi);
    expect(r).toEqual({ ok: true, value: { agentDid: agent.did, publicJwk: agent.publicJwk } });
    expect(JSON.stringify(r)).not.toContain(agent.privateJwk.d);
    expect(dpapi.unprotectCalls).toHaveLength(1);
  });

  it('returns unreadable when the recovered key does not match the header DID', async () => {
    const fs = win();
    const dpapi = createFakeDpapi();
    fs.seedFile(path, await v2File(dpapi, other, agent));
    expect(await readAgentIdentity(fs, 'C:\\s', dpapi)).toEqual({ ok: false, reason: 'undecryptable' });
  });

  it('returns unreadable for V2 on POSIX, without calling Dpapi', async () => {
    const fs = createMemoryFs();
    const dpapi = createFakeDpapi();
    fs.seedFile(`/s/${AGENT_KEY_FILE}`, await v2File(dpapi));
    expect(await readAgentIdentity(fs, '/s', dpapi)).toEqual({ ok: false, reason: 'undecryptable' });
    expect(dpapi.unprotectCalls).toHaveLength(0);
  });

  it('returns unreadable for V2 without a Dpapi', async () => {
    const fs = win();
    fs.seedFile(path, await v2File(createFakeDpapi()));
    expect(await readAgentIdentity(fs, 'C:\\s')).toEqual({ ok: false, reason: 'undecryptable' });
  });

  it.each(['dpapi_timeout', 'dpapi_failed', 'dpapi_unsupported', 'dpapi_bad_output'] as const)(
    'returns unreadable when DPAPI fails with %s',
    async (code) => {
      const fs = win();
      const dpapi = createFakeDpapi();
      fs.seedFile(path, await v2File(dpapi));
      dpapi.failWith(code);
      expect(await readAgentIdentity(fs, 'C:\\s', dpapi)).toEqual({ ok: false, reason: 'undecryptable' });
    },
  );

  it('does not accept a recovered key with a different identity than the owner key', async () => {
    const owner = await ownerKey();
    const fs = win();
    const dpapi = createFakeDpapi();
    fs.seedFile(path, await v2File(dpapi, owner, agent));
    expect((await readAgentIdentity(fs, 'C:\\s', dpapi)).ok).toBe(false);
  });
});
