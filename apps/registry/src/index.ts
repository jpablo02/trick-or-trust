// Library surface of @trick-or-trust/registry, for in-process use by tools/gatekeeper-e2e.
// The service itself starts from `server.ts` (the `start` script); importing this module starts nothing.
export { createApp } from './app.js';
export { loadConfig } from './config.js';
export type { Config } from './config.js';
export { MAX_TRACKED_CLIENTS, RATE_WINDOW_MS } from './constants.js';
export type { Deps } from './deps.js';
export type { GitHubClient } from './github.js';
export { InMemoryStore } from './memory-store.js';
export { createRateLimiter } from './rate-limit.js';
export { openRevocationStore } from './revocation-store.js';
export type { RevocationStore } from './revocation-store.js';
