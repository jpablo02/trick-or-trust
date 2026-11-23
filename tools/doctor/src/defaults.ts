/** Configuration constants for the Doctor. Paths resolve against the checkout root unless noted. */
export const DEFAULTS = {
  walletOrigin: 'http://localhost:5173',
  relayOrigin: 'http://localhost:8788',
  registryOrigin: 'http://localhost:8787',
  scanMaxBytes: 1_048_576, // 1 MiB
  envMaxBytes: 65_536,
  logTailBytes: 65_536, // 64 KiB
  gatewayLogTailBytes: 1_048_576, // 1 MiB window of the Crew gateway log
  lastDecisions: 3,
  toolNameMax: 40,
  onlineTimeoutMs: 5000,
  responseBodyMaxBytes: 65_536,
} as const;

export const FILES = {
  registryEnv: 'apps/registry/.env',
  walletEnv: 'apps/wallet/.env.local',
  relayEnv: 'apps/relay/.env',
  crewHooks: '.kiro/crew/hooks.json', // relative to the home directory
  crewGatewayLog: '.kiro/crew/gateway.log', // relative to the home directory
  guardBin: 'packages/guard/dist/bin/guard.js',
  agentBin: 'packages/guard/dist/bin/agent.js',
  registryEntry: 'apps/registry/dist/server.js',
  relayEntry: 'apps/relay/dist/server.js',
} as const;
