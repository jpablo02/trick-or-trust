import { buildGatekeeper, listen, nodeAdapters, prepareDataDir } from './adapters.js';
import type { RunningServer } from './adapters.js';
import { loadConfigOrThrow } from './config.js';

export { loadConfig, loadConfigOrThrow, isAllowedPaymentOption } from './config.js';
export type { Config, ConfigError, ConfigResult } from './config.js';
export { ALLOWED_ASSET, ALLOWED_NETWORK, ALLOWED_SCHEME } from './constants.js';
export { buildGatekeeper, listen, nodeAdapters, MAX_REQUEST_HEADER_BYTES } from './adapters.js';
export type { Adapters, Gatekeeper, GatekeeperOverrides, ListenOptions, RunningServer } from './adapters.js';

/**
 * Reads the environment, wires the Library and listens. Throws with the variable name only on a bad setting.
 * Called by `server.ts` (the `start` script); importing this module starts nothing.
 */
export async function start(env: Readonly<Record<string, string | undefined>>): Promise<RunningServer> {
  const config = loadConfigOrThrow(env);
  await prepareDataDir(config.dataDir);
  const gatekeeper = buildGatekeeper(config, nodeAdapters());
  return listen(gatekeeper, config);
}
