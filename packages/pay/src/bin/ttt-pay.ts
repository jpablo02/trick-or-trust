#!/usr/bin/env node
// Entry point of the `ttt-pay` command. Subcommands are listed in the one table of `cli/dispatch.ts`.
import { runCli } from '../cli/dispatch.js';

const code = await runCli(process.argv.slice(2), { stdout: (text) => void process.stdout.write(text), stderr: (text) => void process.stderr.write(text) });
// `undefined` means a long-running command (the stdio server) already finished or keeps the process alive.
if (code !== undefined) process.exit(code);
