#!/usr/bin/env node
// Production wiring for the Guard hook. Exit code 0 allows, 2 denies.
import { randomBytes } from 'node:crypto';
import {
  createClock,
  createFs,
  createNetwork,
  createProcess,
  createProcessRunner,
  createStdin,
} from '../adapters/index.js';
import { createDpapi } from '../dpapi.js';
import { runGuard } from '../guard.js';

const runner = createProcessRunner();

process.exit(
  await runGuard({
    clock: createClock(),
    net: createNetwork(),
    fs: createFs(),
    stdin: createStdin(),
    proc: createProcess(),
    runner,
    dpapi: createDpapi(runner, process.env['SystemRoot']),
    random: (bytes) => new Uint8Array(randomBytes(bytes)),
  }),
);
