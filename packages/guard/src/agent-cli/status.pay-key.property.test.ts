// Feature: agent-payments, Property 20: ttt-agent status never prints the key or the blob.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createFakeProcess, createFakeTty, createMemoryFs, createVirtualClock } from '../testing/index.js';
import { runInit, type AgentCliDeps } from './init.js';
import { PAY_KEY_FILE } from './pay-key-status.js';
import { runStatus } from './status.js';

const ADDRESS = `0x${'ab'.repeat(20)}`;
const hex = fc.stringMatching(/^[0-9a-f]{64}$/);

async function world() {
  const fs = createMemoryFs();
  const tty = createFakeTty();
  const deps: AgentCliDeps = { fs, tty, clock: createVirtualClock(0, false), proc: createFakeProcess() };
  expect(await runInit(deps)).toBe(0);
  tty.written.length = 0;
  return { fs, tty, deps, path: `/home/tester/.trick-or-trust/agent/${PAY_KEY_FILE}` };
}

describe('ttt-agent status: Pay_Key (property)', () => {
  it('Feature: agent-payments, Property 20: any file content never reaches the output unless it is the address', async () => {
    await fc.assert(
      fc.asyncProperty(hex, hex, fc.boolean(), async (keyHex, blobSeed, v1) => {
        const { fs, tty, deps, path } = await world();
        const blob = Buffer.from(blobSeed, 'hex').toString('base64');
        const text = v1
          ? JSON.stringify({ v: 1, address: ADDRESS, privateKey: `0x${keyHex}` })
          : JSON.stringify({ v: 2, protection: 'dpapi', address: ADDRESS, blob });
        fs.seedFile(path, text, 0o600);
        expect(await runStatus(deps)).toBe(0);
        const out = [...tty.written, ...tty.errors].join('');
        expect(out).toContain(ADDRESS);
        expect(out).not.toContain(keyHex);
        expect(out).not.toContain(blob);
      }),
      { numRuns: 100 },
    );
  });
});
