import fc from 'fast-check';
import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, it } from 'vitest';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import type { Config } from './config.js';
import type { Deps } from './deps.js';
import type { GitHubClient } from './github.js';
import { InMemoryStore } from './memory-store.js';
import { createRateLimiter } from './rate-limit.js';
import { PRE_AUTH_GRANT } from './token.js';

// Feature: registry, Property 7: Pre_Authorized_Code is accepted at most once
// **Validates: Requirements 5.2, 10.2, 12.1**

const BASE = 'https://registry.example';
let config: Config;

beforeAll(async () => {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  const loaded = loadConfig({
    REGISTRY_KEY: JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }),
    GITHUB_CLIENT_ID: 'id',
    GITHUB_CLIENT_SECRET: 'secret',
    PUBLIC_BASE_URL: BASE,
  });
  if (!loaded.ok) throw new Error('config failed');
  config = loaded.value;
});

const github: GitHubClient = {
  authorizeUrl: (state, redirectUri) => `https://github.example/authorize?state=${state}&r=${redirectUri}`,
  fetchProfile: () => Promise.resolve({ login: 'octo', name: 'Octo Cat' }),
};

function makeApp() {
  const clock = () => 1_000_000;
  let counter = 0;
  // Counter-based bytes so every generated access token and nonce is unique.
  const random = (n: number): Uint8Array => {
    counter += 1;
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = (counter * 31 + i * 7) & 0xff;
    out[0] = counter & 0xff;
    out[1] = (counter >> 8) & 0xff;
    out[2] = (counter >> 16) & 0xff;
    return out;
  };
  const store = new InMemoryStore(clock, { maxEntries: 5000, maxNonces: 5000 });
  const deps: Deps = {
    config,
    clock,
    random,
    store,
    github,
    rateLimiter: createRateLimiter(clock, { limit: 1_000_000, windowMs: 60_000, maxClients: 10 }),
    clientAddress: () => '203.0.113.1',
  };
  return { app: createApp(deps, { log: () => undefined }), store };
}

interface Outcome {
  index: number;
  ok: boolean;
  error?: string;
}

describe('Property 7: Pre_Authorized_Code is accepted at most once', () => {
  it('yields exactly one success per code and invalid_grant for every other attempt', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 6 }),
        // Extra attempts as (code index seed) values, shuffled with the mandatory first attempts.
        fc.array(fc.nat({ max: 5 }), { maxLength: 15 }),
        // Batch sizes: how many attempts run concurrently via Promise.all (1 = sequential).
        fc.array(fc.integer({ min: 1, max: 8 }), { minLength: 1, maxLength: 10 }),
        fc.boolean(),
        async (codeCount, extras, batchSizes, form) => {
          const { app, store } = makeApp();
          const codes = Array.from({ length: codeCount }, (_, i) => `code-${i}-abcdefghijklmnop`);
          for (let i = 0; i < codeCount; i++) {
            await store.putPreAuthCode({
              code: codes[i]!,
              sid: `sid-${i}`,
              name: `Owner ${i}`,
              expiresAt: 2_000_000,
            });
          }
          // Every code is attempted at least once, plus arbitrary repeats, in arbitrary order.
          const attempts = [...codes.keys(), ...extras.map((e) => e % codeCount)];
          const order = await fc.sample(fc.shuffledSubarray(attempts, { minLength: attempts.length }), 1);
          const queue = order[0]!;

          const redeem = async (index: number): Promise<Outcome> => {
            const payload = { grant_type: PRE_AUTH_GRANT, 'pre-authorized_code': codes[index]! };
            const res = await app.request('/token', form
              ? {
                  method: 'POST',
                  headers: { 'content-type': 'application/x-www-form-urlencoded' },
                  body: new URLSearchParams(payload).toString(),
                }
              : {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify(payload),
                });
            const json = (await res.json()) as { error?: string; access_token?: string };
            if (res.status === 200 && typeof json.access_token === 'string') return { index, ok: true };
            return json.error === undefined
              ? { index, ok: false }
              : { index, ok: false, error: json.error };
          };

          const outcomes: Outcome[] = [];
          let pos = 0;
          let b = 0;
          while (pos < queue.length) {
            const size = batchSizes[b % batchSizes.length]!;
            b += 1;
            const batch = queue.slice(pos, pos + size);
            pos += size;
            outcomes.push(...(await Promise.all(batch.map(redeem))));
          }

          for (let i = 0; i < codeCount; i++) {
            const mine = outcomes.filter((o) => o.index === i);
            if (mine.filter((o) => o.ok).length !== 1) return false;
            if (!mine.filter((o) => !o.ok).every((o) => o.error === 'invalid_grant')) return false;
          }
          // The code can never be redeemed again afterwards.
          return (await store.consumePreAuthCode(codes[0]!)) === undefined;
        },
      ),
      { numRuns: 100 },
    );
  });
});
