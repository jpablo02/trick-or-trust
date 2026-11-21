#!/usr/bin/env node
// Production wiring for the Guard hook. Exit code 0 allows, 2 denies.
import { randomBytes } from 'node:crypto';
import { createClock, createFs, createNetwork, createProcess, createStdin } from '../adapters/index.js';
import { runGuard } from '../guard.js';

process.exit(
  await runGuard({
    clock: createClock(),
    net: createNetwork(),
    fs: createFs(),
    stdin: createStdin(),
    proc: createProcess(),
    random: (bytes) => new Uint8Array(randomBytes(bytes)),
  }),
);
