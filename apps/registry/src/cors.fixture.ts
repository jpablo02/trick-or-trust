import { exportJWK, generateKeyPair } from 'jose';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import type { Deps } from './deps.js';
import { GitHubError } from './github.js';
import type { GitHubClient } from './github.js';
import { InMemoryStore } from './memory-store.js';
import { createRateLimiter } from './rate-limit.js';

const github: GitHubClient = {
  authorizeUrl: (state, redirectUri) => `https://github.example/authorize?state=${state}&r=${redirectUri}`,
  fetchProfile: () => Promise.reject(new GitHubError('stub')),
};

/** Builds a Registry app for CORS tests with the given allowed origins. Call once per test file. */
export async function makeCorsAppFactory(): Promise<(allowedOrigins: readonly string[]) => ReturnType<typeof createApp>> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  const loaded = loadConfig({
    REGISTRY_KEY: JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }),
    GITHUB_CLIENT_ID: 'id',
    GITHUB_CLIENT_SECRET: 'secret',
    PUBLIC_BASE_URL: 'https://registry.example',
  });
  if (!loaded.ok) throw new Error('config failed');
  const base: Config = loaded.value;
  return (allowedOrigins) => {
    const clock = () => 1_000_000;
    const deps: Deps = {
      config: { ...base, allowedOrigins },
      clock,
      random: (n) => new Uint8Array(n).fill(7),
      store: new InMemoryStore(clock, { maxEntries: 10, maxNonces: 10 }),
      github,
      rateLimiter: createRateLimiter(clock, { limit: 1000, windowMs: 60_000, maxClients: 10 }),
      clientAddress: () => '203.0.113.1',
    };
    return createApp(deps, { log: () => undefined });
  };
}
