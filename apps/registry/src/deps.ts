import type { Context } from 'hono';

export type Clock = () => number; // epoch ms, injected
export type Random = (bytes: number) => Uint8Array; // CSPRNG, node:crypto randomBytes in production

// Placeholders for modules that arrive in later tasks (config.ts, store.ts,
// github.ts, rate-limit.ts). Replace each with a type-only import from the real
// module when it exists.
import type { Config } from './config.js';
import type { GitHubClient } from './github.js';
export type { GitHubClient };
import type { IssuanceStore } from './store.js';
import type { RateLimiter } from './rate-limit.js';
export type { RateLimiter };

import type { RevocationStore } from './revocation-store.js';

export interface Deps {
  /** Owner-signed revocation lists. Undefined when REGISTRY_DATA_DIR is unset: the routes answer 503. */
  revocations?: RevocationStore;
  config: Config;
  clock: Clock;
  random: Random;
  store: IssuanceStore;
  github: GitHubClient;
  rateLimiter: RateLimiter;
  /** Remote address of the connection; tests inject a fixed or generated value. */
  clientAddress: (c: Context) => string;
}
