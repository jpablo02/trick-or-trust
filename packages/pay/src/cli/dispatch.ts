// The one dispatch table of the `ttt-pay` command. To add a subcommand, add one entry to `COMMANDS` and nothing else.
// A handler gets the arguments after the subcommand and returns the exit code.
import { connectCommand } from './connect.js';
import { keygenCommand } from './keygen.js';
import { mandateCommand } from './mandate.js';
import { revocationsCommand } from './revocations.js';
import { runServe } from './serve.js';

/** Where a command writes. The bin wires them to standard output and standard error; tests collect the text. */
export interface CliIo {
  stdout(text: string): void;
  stderr(text: string): void;
}

export type CommandHandler = (args: readonly string[], io: CliIo) => Promise<number | undefined>;

export const USAGE =
  'usage: ttt-pay serve | keygen | mandate receive | mandate import <file|-> | revocations sync\n' +
  '       ttt-pay connect [--counterparty <origin>] [--max-per-payment <usdc>] [--max-per-day <usdc>] [--days 7|30|90] [--relay <origin>] [--owner <did:jwk>]\n';

/** Placeholder for a command that a later task builds. Fails closed with a fixed message and exit code 2. */
export function notWired(name: string, task: string): CommandHandler {
  return async (_args, io) => {
    io.stderr(`ttt-pay: \`${name}\` is not wired yet (agent-payments task ${task}).\n`);
    return 2;
  };
}

/** The subcommands. A handler may return `undefined` to keep the process alive (the stdio server does). */
export const COMMANDS: Readonly<Record<string, CommandHandler>> = {
  serve: runServe,
  keygen: keygenCommand,
  mandate: mandateCommand,
  revocations: revocationsCommand,
  connect: connectCommand,
};

/** Runs the command named by `argv[0]`. An unknown or missing name prints the usage and returns 2. */
export async function runCli(argv: readonly string[], io: CliIo, commands: Readonly<Record<string, CommandHandler>> = COMMANDS): Promise<number | undefined> {
  const [name, ...rest] = argv;
  const handler = name === undefined || !Object.hasOwn(commands, name) ? undefined : commands[name];
  if (handler === undefined) {
    io.stderr(USAGE);
    return 2;
  }
  try {
    return await handler(rest, io);
  } catch {
    io.stderr('ttt-pay: the command failed.\n');
    return 1;
  }
}
