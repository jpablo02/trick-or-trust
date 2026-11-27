import { randomBytes } from 'node:crypto';
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context } from 'hono';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { MAX_TRACKED_CLIENTS, RATE_WINDOW_MS } from './constants.js';
import type { Deps } from './deps.js';
import { createGitHubClient } from './github.js';
import { InMemoryStore } from './memory-store.js';
import { createRateLimiter } from './rate-limit.js';
import { openRevocationStore } from './revocation-store.js';

/**
 * Edge of the service: the only file that reads `process.env`.
 * On a configuration failure it prints the variable name only and exits with code 1.
 */
const loaded = loadConfig(process.env);
if (!loaded.ok) {
  console.error(`Invalid or missing configuration: ${loaded.error.variable}`);
  process.exit(1);
}
const config = loaded.value;

const clock = () => Date.now();

/**
 * Remote address of the TCP connection, as reported by @hono/node-server.
 * X-Forwarded-For is deliberately NOT trusted: any client can forge it, which would
 * let an attacker dodge the nonce rate limit. If the Registry is deployed behind a
 * reverse proxy, every request then shares the proxy's address; handle that with a
 * deliberate, explicit change rather than by trusting headers by default.
 * An unknown address maps to one shared bucket, which fails closed.
 */
function clientAddress(c: Context): string {
  return getConnInfo(c).remote.address ?? 'unknown';
}

// Revocation lists persist only when REGISTRY_DATA_DIR is set; otherwise the routes answer 503.
const revocations = config.dataDir === undefined ? undefined : await openRevocationStore(config.dataDir);

const deps: Deps = {
  ...(revocations === undefined ? {} : { revocations }),
  config,
  clock,
  random: (bytes) => new Uint8Array(randomBytes(bytes)),
  store: new InMemoryStore(clock, { maxEntries: config.storeMaxEntries, maxNonces: config.nonceMaxEntries }),
  github: createGitHubClient({ clientId: config.githubClientId, clientSecret: config.githubClientSecret }),
  rateLimiter: createRateLimiter(clock, {
    limit: config.nonceRateLimit,
    windowMs: RATE_WINDOW_MS,
    maxClients: MAX_TRACKED_CLIENTS,
  }),
  clientAddress,
};

serve({ fetch: createApp(deps).fetch, port: config.port }, (info) => {
  console.log(`Registry listening on port ${info.port}`);
});
