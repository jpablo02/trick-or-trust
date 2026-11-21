#!/usr/bin/env node
// Production wiring for `ttt-agent`. Exit code 0 on success, 1 on failure.
import { randomBytes } from 'node:crypto';
import { createClock, createFs, createNetwork, createProcess, createTty } from '../adapters/index.js';
import { runAgentCli } from '../agent-cli/index.js';

const proc = createProcess();

process.exit(
  await runAgentCli(
    {
      clock: createClock(),
      net: createNetwork(),
      fs: createFs(),
      tty: createTty(),
      proc,
      random: (bytes) => new Uint8Array(randomBytes(bytes)),
    },
    proc.argv(),
  ),
);
