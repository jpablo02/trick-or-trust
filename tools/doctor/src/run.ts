/**
 * Testable entry: parses arguments, runs the Checks and writes the report.
 * Ports, root and writers are injected; this file never exits the process.
 */
import { parseArgs } from './args.js';
import { createCheckContext } from './check-context.js';
import { allChecks } from './checks/index.js';
import type { Ports } from './ports.js';
import { gate, createSecretRegistry, writeReport, type Writer } from './report.js';
import { exitCode, runChecks } from './runner.js';
import { MESSAGES } from './safe.js';
import type { Check } from './types.js';

export const USAGE_EXIT_CODE = 2;

export interface RunInput {
  readonly argv: readonly string[];
  readonly root: string;
  readonly ports: Ports;
  readonly out: Writer;
  readonly err: Writer;
  readonly checks?: readonly Check[];
}

/** Returns the process exit code: 0, 1 (a required Check failed) or 2 (usage). */
export async function run(input: RunInput): Promise<number> {
  const secrets = createSecretRegistry();
  const args = parseArgs(input.argv);
  if ('usage' in args) {
    for (const line of gate([MESSAGES.usage], secrets)) input.err(line);
    return USAGE_EXIT_CODE;
  }
  const ctx = createCheckContext({ root: input.root, online: args.online, ports: input.ports, secrets });
  const results = await runChecks(input.checks ?? allChecks, ctx);
  writeReport(results, secrets, input.out, input.err);
  return exitCode(results);
}
