import { randomBytes } from 'node:crypto';
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { createRelay } from './app.js';
import { loadConfig } from './config.js';
import { PURGE_INTERVAL_MS } from './constants.js';

/**
 * Edge of the service: the only file that reads `process.env`.
 * On a configuration failure it prints the variable name only and exits with code 1.
 */
const loaded = loadConfig(process.env);
if (!loaded.ok) {
  console.error(`Invalid configuration: ${loaded.error.variable}`);
  process.exit(1);
}

const clock = (): number => Date.now();

const { app, purge } = createRelay({
  config: loaded.value,
  clock,
  random: (bytes) => new Uint8Array(randomBytes(bytes)),
  clientAddress: (c) => getConnInfo(c).remote.address ?? 'unknown',
});

const timer = setInterval(() => {
  try {
    purge(clock());
  } catch {
    // A failed purge must not stop the server; the next tick retries.
  }
}, PURGE_INTERVAL_MS);
timer.unref();

const server = serve({ fetch: app.fetch, port: loaded.value.port }, (info) => {
  console.log(`Relay listening on port ${info.port}`);
});

const shutdown = (): void => {
  clearInterval(timer);
  server.close();
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
