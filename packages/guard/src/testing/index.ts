// Test support only: never imported by production code.
import type { GuardDeps } from '../deps.js';
import { createVirtualClock, type VirtualClock } from './clock.js';
import { createMemoryFs, type MemoryFs, type MemoryFsOptions } from './fs.js';
import {
  createFakeProcess,
  createFakeStdin,
  createFakeTty,
  type FakeProcess,
  type FakeProcessOptions,
  type FakeStdin,
  type FakeTty,
} from './io.js';
import { createScriptedNetwork, type ScriptedNetwork } from './network.js';

export * from './chaos-run.js';
export * from './clock.js';
export * from './dpapi.js';
export * from './elapsed.js';
export * from './fs.js';
export * from './io.js';
export * from './keys.js';
export * from './network.js';
export * from './oracle.js';
export * from './relay-chaos.js';
export * from './runner.js';

export interface TestWorld {
  deps: GuardDeps;
  clock: VirtualClock;
  net: ScriptedNetwork;
  fs: MemoryFs;
  stdin: FakeStdin;
  tty: FakeTty;
  proc: FakeProcess;
}

/** Deterministic bytes (counter based). The Guard uses `random` for pairing codes only. */
function counterRandom(): (bytes: number) => Uint8Array {
  let n = 0;
  return (bytes) => Uint8Array.from({ length: bytes }, () => n++ & 0xff);
}

export function createTestWorld(
  options: { stdin?: string; fs?: MemoryFsOptions; proc?: FakeProcessOptions } = {},
): TestWorld {
  const clock = createVirtualClock();
  const net = createScriptedNetwork(clock);
  const fs = createMemoryFs(options.fs);
  const stdin = createFakeStdin(options.stdin === undefined ? [] : [options.stdin]);
  const proc = createFakeProcess(options.proc);
  const tty = createFakeTty();
  return { deps: { clock, net, fs, stdin, proc, random: counterRandom() }, clock, net, fs, stdin, tty, proc };
}
