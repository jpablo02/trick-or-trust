// `ttt-agent status` reports the Pay_Key (agent-payments Requirement 6.10): address and protection level, never the key.
import { describe, expect, it } from 'vitest';
import { createFakeProcess, createFakeTty, createMemoryFs, createVirtualClock } from '../testing/index.js';
import { runInit, type AgentCliDeps } from './init.js';
import { parsePayKeyPublic, PAY_KEY_FILE, PAY_KEY_STATUS_MESSAGES } from './pay-key-status.js';
import { runStatus } from './status.js';

const ADDRESS = `0x${'ab'.repeat(20)}`;

async function world() {
  const fs = createMemoryFs();
  const tty = createFakeTty();
  const deps: AgentCliDeps = { fs, tty, clock: createVirtualClock(0, false), proc: createFakeProcess() };
  expect(await runInit(deps)).toBe(0);
  tty.written.length = 0;
  return { fs, tty, deps, path: `/home/tester/.trick-or-trust/agent/${PAY_KEY_FILE}` };
}

describe('ttt-agent status: Pay_Key', () => {
  it('prints nothing about a Pay_Key when pay-key.json does not exist', async () => {
    const { tty, deps } = await world();
    expect(await runStatus(deps)).toBe(0);
    const out = tty.written.join('');
    expect(out).not.toContain('Payer_Address');
    expect(out).not.toContain('Payment key');
  });

  it('reports a V1 file as plain-file with its address and never prints the key', async () => {
    const { fs, tty, deps, path } = await world();
    const secret = `0x${'cd'.repeat(32)}`;
    fs.seedFile(path, JSON.stringify({ v: 1, address: ADDRESS, privateKey: secret }), 0o600);
    expect(await runStatus(deps)).toBe(0);
    const out = [...tty.written, ...tty.errors].join('');
    expect(out).toContain(`Payer_Address: ${ADDRESS}\nPayment key protection: plain-file\n`);
    expect(out).not.toContain('cd'.repeat(32));
  });

  it('reports a V2 file as dpapi and never prints the blob', async () => {
    const { fs, tty, deps, path } = await world();
    fs.seedFile(path, JSON.stringify({ v: 2, protection: 'dpapi', address: ADDRESS, blob: 'U0VDUkVUQkxPQg==' }), 0o600);
    expect(await runStatus(deps)).toBe(0);
    const out = [...tty.written, ...tty.errors].join('');
    expect(out).toContain(`Payer_Address: ${ADDRESS}\nPayment key protection: dpapi\n`);
    expect(out).not.toContain('U0VDUkVUQkxPQg');
  });

  it('a damaged file gives one fixed line and no content', async () => {
    const { fs, tty, deps, path } = await world();
    fs.seedFile(path, '{"v":1,"address":"nope","privateKey":"SECRET-TEXT"}', 0o600);
    expect(await runStatus(deps)).toBe(0);
    const out = tty.written.join('');
    expect(out).toContain(PAY_KEY_STATUS_MESSAGES.unreadable);
    expect(out).not.toContain('SECRET-TEXT');
  });
});

describe('parsePayKeyPublic', () => {
  it('is strict: extra members, wrong versions and bad shapes give undefined', () => {
    const ok = { v: 1, address: ADDRESS, privateKey: `0x${'cd'.repeat(32)}` };
    expect(parsePayKeyPublic(JSON.stringify(ok))).toEqual({ address: ADDRESS, protection: 'plain-file' });
    expect(parsePayKeyPublic(`\uFEFF${JSON.stringify(ok)}`)?.protection).toBe('plain-file');
    for (const bad of [
      { ...ok, extra: 1 },
      { ...ok, v: 3 },
      { ...ok, address: '0x12' },
      { ...ok, privateKey: '0x12' },
      { v: 2, protection: 'plain', address: ADDRESS, blob: 'QQ==' },
      { v: 2, protection: 'dpapi', address: ADDRESS, blob: '' },
      { v: 2, protection: 'dpapi', address: ADDRESS, blob: 'not base64!' },
    ]) {
      expect(parsePayKeyPublic(JSON.stringify(bad))).toBeUndefined();
    }
    for (const junk of [undefined, 5, '', '[]', 'null', '{']) expect(parsePayKeyPublic(junk)).toBeUndefined();
  });
});
