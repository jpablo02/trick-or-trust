import { beforeAll, describe, expect, it } from 'vitest';
import { AGENT_KEY_FILE, BINDING_FILE, readAgentIdentity, readBindingCredential } from './keystore.js';
import { agentKey, createMemoryFs } from './testing/index.js';

let agent: Awaited<ReturnType<typeof agentKey>>;
beforeAll(async () => {
  agent = await agentKey();
});

describe('keystore', () => {
  it('keeps only the public part of the agent key', async () => {
    const fs = createMemoryFs();
    fs.seedFile(`/s/${AGENT_KEY_FILE}`, JSON.stringify({ v: 1, privateJwk: agent.privateJwk }));
    const r = await readAgentIdentity(fs, '/s');
    expect(r).toEqual({ ok: true, value: { agentDid: agent.did, publicJwk: agent.publicJwk } });
    expect(JSON.stringify(r)).not.toContain(agent.privateJwk.d);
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
