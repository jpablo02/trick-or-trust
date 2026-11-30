// `ttt-pay serve`: the stdio MCP server (Requirement 7.10). Settings come from the process environment and the
// Guard_Env_File, as for the Guard. Nothing is printed to standard output here: that stream belongs to the MCP protocol.
import { randomBytes } from 'node:crypto';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  createClock,
  createNetwork,
  createProcess,
  createProcessRunner,
  createPushDepsFactory,
  createDpapi,
  resolveStoreDir,
  type DenyCode,
  type Dpapi,
} from '@trick-or-trust/guard';
import { createPayFs } from '../adapters.js';
import { loadPayConfigFromSources } from '../config.js';
import type { PayDeps } from '../deps.js';
import { payCodeFromDeny, payError, type PayErrorCode } from '../errors.js';
import { createPayTool, type PayOutput, type PayTool } from '../pay-tool.js';
import { createPayServer } from '../server.js';
import { createLazySigner } from '../signer.js';
import type { CliIo } from './dispatch.js';

export interface ServeDeps {
  readonly deps: PayDeps;
  readonly transport: Transport;
}

export interface ServeStarted {
  /** Resolves when the client closes the connection. */
  readonly closed: Promise<void>;
  /** Closes the connection. */
  close(): Promise<void>;
}

/** A tool that answers every call with one fixed refusal (a setup problem the Owner has to fix). */
function refusing(code: PayErrorCode): Pick<PayTool, 'pay'> {
  return { pay: async (): Promise<PayOutput> => payError(code) };
}

/**
 * Loads the settings and the Pay_Key's address, builds the tool and the server, and connects it. A setting or a key
 * that cannot be used does not stop the server: every call then returns the matching error code, so the agent and the
 * Owner see the reason instead of a dead connection. Never throws.
 */
export async function startServer(serve: ServeDeps, io: CliIo): Promise<ServeStarted> {
  const { deps } = serve;
  let tool: Pick<PayTool, 'pay'>;
  const config = await loadPayConfigFromSources({ fs: deps.fs, proc: deps.proc }).catch(() => undefined);
  if (config === undefined || !config.ok) {
    const code: DenyCode = config === undefined ? 'internal_error' : config.error.code;
    const names = config !== undefined && !config.ok ? (config.error.names ?? []) : [];
    io.stderr(`ttt-pay: the settings cannot be used (${code}${names.length > 0 ? `: ${names.join(', ')}` : ''}).\n`);
    tool = refusing(payCodeFromDeny(code));
  } else {
    const dpapi: Dpapi | undefined = deps.dpapi ?? (deps.runner === undefined ? undefined : createDpapi(deps.runner, deps.proc.env('SystemRoot')));
    const storeDir = resolveStoreDir(deps.fs, config.value.base.agentStore);
    const signer = await createLazySigner({ fs: deps.fs, storeDir, dpapi }).catch(() => undefined);
    if (signer === undefined || !signer.ok) {
      io.stderr('ttt-pay: the payment key cannot be read. Run `ttt-pay keygen` first.\n');
      tool = refusing('key_unreadable');
    } else {
      tool = createPayTool({ deps, config: config.value, signer: signer.signer });
    }
  }
  const server = createPayServer(tool);
  const closed = new Promise<void>((resolve) => {
    server.server.onclose = () => resolve();
  });
  await server.connect(serve.transport);
  return { closed, close: () => server.close() };
}

/** The production deps of `ttt-pay serve`, including the push sender used by `askOwner` (wallet-push, 5.9). */
export function buildServeDeps(): PayDeps {
  const fs = createPayFs();
  return {
    clock: createClock(),
    net: createNetwork(),
    fs,
    push: createPushDepsFactory(fs),
    stdin: { chunks: async function* () {} },
    proc: createProcess(),
    runner: createProcessRunner(),
    random: (bytes) => new Uint8Array(randomBytes(bytes)),
  };
}

/** Production wiring of `ttt-pay serve`. Returns `undefined` so the process stays alive until the client disconnects. */
export async function runServe(_args: readonly string[], io: CliIo): Promise<number | undefined> {
  const deps = buildServeDeps();
  try {
    const started = await startServer({ deps, transport: new StdioServerTransport() }, io);
    // The stdio transport does not notice that the client closed standard input: end the session here.
    const end = (): void => void started.close().catch(() => undefined);
    process.stdin.once('end', end);
    process.stdin.once('close', end);
    await started.closed;
    return 0;
  } catch {
    io.stderr('ttt-pay: the server could not start.\n');
    return 1;
  }
}
