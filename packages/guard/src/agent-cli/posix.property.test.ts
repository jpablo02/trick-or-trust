import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { AGENT_KEY_FILE } from '../keystore.js';
import { createFakeRunner, createFakeTty, createTestWorld, type MemoryFs } from '../testing/index.js';
import { runAgentCli, type AgentCliRunDeps } from './index.js';

const STORE = '/home/tester/.trick-or-trust/agent';
const KEY_PATH = `${STORE}/${AGENT_KEY_FILE}`;
const RELAY = 'https://relay.example';

type Command = 'init' | 'status' | 'protect' | 'bind';

function setup() {
  const world = createTestWorld({
    proc: { env: { TTT_AGENT_STORE: STORE, TTT_RELAY_ORIGIN: RELAY } },
  });
  const runner = createFakeRunner();
  const tty = createFakeTty();
  const deps: AgentCliRunDeps = { ...world.deps, tty, runner };
  return { world, runner, tty, deps };
}

function snapshot(fs: MemoryFs): string {
  return JSON.stringify(fs.list().map((p) => [p, fs.read(p) ?? null, fs.modeOf(p) ?? null]));
}

describe('ttt-agent on POSIX (property)', () => {
  // Feature: agent-key-store-protection, Property 11: Off Windows no platform tool runs
  // **Validates: Requirements 8.7, 10.1, 10.2**
  it('runs no platform tool for any command, init writes V1 with 0700/0600, protect changes no file', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Command>('init', 'status', 'protect', 'bind'),
        fc.boolean(),
        async (command, keyExists) => {
          const { world, runner, deps } = setup();
          const fs = world.fs;
          if (keyExists || command !== 'init') {
            expect(await runAgentCli(deps, ['init'])).toBe(0);
          }
          const before = snapshot(fs);
          const callsBefore = fs.calls['writeFileAtomic'] ?? 0;

          const argv = command === 'bind' ? ['bind', '--relay', RELAY] : [command];
          await runAgentCli(deps, argv);

          expect(runner.calls).toHaveLength(0);

          const key = JSON.parse(fs.read(KEY_PATH) as string) as { v: number; privateJwk: { d: string } };
          expect(key.v).toBe(1);
          expect(typeof key.privateJwk.d).toBe('string');
          expect(fs.modeOf(STORE)).toBe(0o700);
          expect(fs.modeOf(KEY_PATH)).toBe(0o600);
          if (command === 'protect') {
            expect(snapshot(fs)).toBe(before);
            expect(fs.calls['writeFileAtomic'] ?? 0).toBe(callsBefore);
          }
        },
      ),
      { numRuns: 100 },
    );
  }, 60_000);
});
