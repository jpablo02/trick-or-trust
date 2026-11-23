// `ttt-agent` entry point (Requirements 15.1, 16.1, 19): dispatches `init`, `bind` and `status`.
import type { Clock, Fs, Network, Process, Tty } from '../deps.js';
import { resolveStoreDir } from '../keystore.js';
import { runBind } from './bind.js';
import { runInit, type AgentCliDeps } from './init.js';
import { CLI_MESSAGES, HELP_TEXT, fill } from './messages.js';
import { runProtect } from './protect.js';
import { runStatus } from './status.js';

export interface AgentCliRunDeps extends AgentCliDeps {
  readonly clock: Clock;
  readonly fs: Fs;
  readonly tty: Tty;
  readonly proc: Process;
  readonly net: Network;
  readonly random: (bytes: number) => Uint8Array;
}

interface BindFlags {
  readonly relay?: string;
  readonly owner?: string;
}

type ParsedBind = { ok: true; flags: BindFlags } | { ok: false; message: string };

/** Parses `--relay <v>`, `--relay=<v>`, `--owner <v>`, `--owner=<v>`. Anything else is an error. */
export function parseBindFlags(args: readonly string[]): ParsedBind {
  let relay: string | undefined;
  let owner: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg : arg.slice(0, eq);
    if (name !== '--relay' && name !== '--owner') {
      const message = arg.startsWith('--')
        ? fill(CLI_MESSAGES.unknownOption, { option: name })
        : fill(CLI_MESSAGES.unexpectedArgument, { argument: arg });
      return { ok: false, message };
    }
    let value: string | undefined;
    if (eq !== -1) value = arg.slice(eq + 1);
    else {
      value = args[i + 1];
      i++;
    }
    if (value === undefined || value.length === 0) {
      return { ok: false, message: fill(CLI_MESSAGES.unknownOption, { option: name }) };
    }
    if (name === '--relay') relay = value;
    else owner = value;
  }
  return { ok: true, flags: { ...(relay !== undefined && { relay }), ...(owner !== undefined && { owner }) } };
}

/** Runs the CLI with the arguments after the script path. Returns the exit code. */
export async function runAgentCli(deps: AgentCliRunDeps, argv: readonly string[]): Promise<0 | 1> {
  const [command, ...rest] = argv;
  if (command === undefined || command === '--help' || command === '-h' || command === 'help') {
    deps.tty.write(HELP_TEXT);
    return 0;
  }
  if (command === 'init' || command === 'status' || command === 'protect') {
    if (rest.length > 0) {
      deps.tty.writeError(`${fill(CLI_MESSAGES.unexpectedArgument, { argument: rest[0] as string })}\n`);
      return 1;
    }
    if (command === 'init') return runInit(deps);
    return command === 'status' ? runStatus(deps) : runProtect(deps);
  }
  if (command === 'bind') {
    const parsed = parseBindFlags(rest);
    if (!parsed.ok) {
      deps.tty.writeError(`${parsed.message}\n`);
      return 1;
    }
    const relay = parsed.flags.relay ?? deps.proc.env('TTT_RELAY_ORIGIN');
    if (relay === undefined || relay.length === 0) {
      deps.tty.writeError(`${CLI_MESSAGES.relayMissing}\n`);
      return 1;
    }
    const storeDir = resolveStoreDir(deps.fs, deps.proc.env('TTT_AGENT_STORE'));
    return runBind(deps, { relayOrigin: relay, storeDir, owner: parsed.flags.owner });
  }
  deps.tty.writeError(`${fill(CLI_MESSAGES.unknownCommand, { command: command.slice(0, 40) })}\n`);
  return 1;
}
