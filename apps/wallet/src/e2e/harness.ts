/**
 * End-to-end harness (test support only; never imported by production code).
 *
 * Boots the real Registry Hono app in-process with an in-memory store, a stubbed GitHub client,
 * the Wallet's fixed clock and a rate limiter, as `apps/registry/src/e2e.test.ts` does. The
 * Wallet's `fetch` is bridged to `app.request`, so every call goes through the HTTP routes. A
 * call to any origin other than the Registry is recorded as a violation and refused.
 */
import { exportJWK, generateKeyPair } from 'jose';
import { createApp } from '@registry-test/app';
import { loadConfig } from '@registry-test/config';
import type { Config } from '@registry-test/config';
import type { Deps } from '@registry-test/deps';
import type { GitHubClient } from '@registry-test/github';
import { InMemoryStore } from '@registry-test/memory-store';
import { createRateLimiter } from '@registry-test/rate-limit';
import type { WalletConfig } from '../config.js';
import { createHostGuardedFetch } from '../hosts.js';
import { runSetup } from '../flows/setup.js';
import { parseOffer } from '../flows/offer.js';
import type { CredentialOffer } from '../flows/offer.js';
import type { IssuanceDeps } from '../flows/issuance.js';
import { MemoryKeyStore } from '../store/memory-store.js';
import type { OwnerKeyRecord } from '../store/types.js';
import { createFixedClock } from '../testing/clock.js';
import type { FixedClock } from '../testing/clock.js';
import { createWebAuthnDouble, deterministicPrf } from '../testing/webauthn-double.js';
import type { WebAuthnDouble } from '../testing/webauthn-double.js';
import { createUnlockGate } from '../unlock/gate.js';
import type { UnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';

export const REGISTRY_BASE_URL = 'https://registry.example';
export const GITHUB_NAME = 'Victor Frankenstein';
export const WALLET_ORIGIN = 'https://wallet.test';
export const WALLET_RP_ID = 'wallet.test';

export interface RegistryHarness {
  readonly baseUrl: string;
  readonly config: Config;
  readonly clock: FixedClock;
  readonly githubName: string;
  /** Wallet-side configuration pinned to this Registry. */
  readonly walletConfig: WalletConfig;
  /** The Registry's Hono app (for direct HTTP-level probing in tests). */
  readonly app: ReturnType<typeof createApp>;
  /** Host-guarded fetch bridged to `app.request`. */
  readonly fetch: typeof fetch;
  /** `METHOD url` of every request the Wallet sent, in order. */
  readonly calls: string[];
  /** Origins outside the test process that something tried to reach. */
  readonly violations: string[];
  /** Registry request log lines (method, path, status). */
  readonly logs: string[];
  /** Signs in through the stubbed GitHub and returns a fresh credential offer. */
  mintOffer(): Promise<CredentialOffer>;
  /** Throws when any call targeted a host outside the test process. */
  assertNoExternalCalls(): void;
}

export async function createRegistryHarness(
  options: { clock?: FixedClock; githubName?: string } = {},
): Promise<RegistryHarness> {
  const clock = options.clock ?? createFixedClock();
  const githubName = options.githubName ?? GITHUB_NAME;

  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  const loaded = loadConfig({
    REGISTRY_KEY: JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }),
    GITHUB_CLIENT_ID: 'stub-id',
    GITHUB_CLIENT_SECRET: 'stub-secret',
    PUBLIC_BASE_URL: REGISTRY_BASE_URL,
  });
  if (!loaded.ok) throw new Error('harness: registry config failed');
  const config = loaded.value;

  const github: GitHubClient = {
    authorizeUrl: (state, redirectUri) =>
      `https://github.example/authorize?state=${encodeURIComponent(state)}&r=${encodeURIComponent(redirectUri)}`,
    fetchProfile: () => Promise.resolve({ login: 'frank', name: githubName }),
  };

  const now = clock.sealClock;
  let counter = 0;
  const deps: Deps = {
    config,
    clock: now,
    random: (n) => {
      counter += 1;
      return new Uint8Array(n).fill(counter % 256);
    },
    store: new InMemoryStore(now, { maxEntries: 50, maxNonces: 50 }),
    github,
    rateLimiter: createRateLimiter(now, { limit: 500, windowMs: 60_000, maxClients: 10 }),
    clientAddress: () => '203.0.113.1',
  };
  const logs: string[] = [];
  const app = createApp(deps, { log: (line) => logs.push(line) });

  const calls: string[] = [];
  const violations: string[] = [];

  // Raw bridge: only reached for the Registry origin; goes through the HTTP routes.
  const bridge = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    return Promise.resolve(app.request(url, init));
  }) as typeof fetch;

  const guarded = createHostGuardedFetch(() => new Set([REGISTRY_BASE_URL]), bridge, { timeoutMs: 30_000 });
  const walletFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    let origin = 'invalid';
    try {
      origin = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).origin;
    } catch {
      /* recorded below as invalid */
    }
    if (origin !== REGISTRY_BASE_URL) violations.push(origin);
    return guarded(input, init);
  }) as typeof fetch;

  async function mintOffer(): Promise<CredentialOffer> {
    const start = await app.request(`${REGISTRY_BASE_URL}/auth/github`);
    if (start.status !== 302) throw new Error(`harness: sign-in start returned ${start.status}`);
    const state = new URL(start.headers.get('location') ?? '').searchParams.get('state') ?? '';
    const cookie = (start.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const cb = await app.request(
      `${REGISTRY_BASE_URL}/auth/github/callback?code=stub&state=${encodeURIComponent(state)}`,
      { headers: { cookie } },
    );
    if (cb.status !== 200) throw new Error(`harness: sign-in callback returned ${cb.status}`);
    const html = await cb.text();
    const href = /<a href="(openid-credential-offer:[^"]+)"/.exec(html)?.[1];
    if (href === undefined) throw new Error('harness: no offer link on the Registry page');
    const parsed = parseOffer(href.replace(/&amp;/g, '&'));
    if (!parsed.ok) throw new Error(`harness: offer did not parse (${parsed.error.code})`);
    return parsed.value;
  }

  return {
    baseUrl: REGISTRY_BASE_URL,
    config,
    clock,
    githubName,
    walletConfig: { registryOrigin: REGISTRY_BASE_URL, registryDid: config.registryDid },
    app,
    fetch: walletFetch,
    calls,
    violations,
    logs,
    mintOffer,
    assertNoExternalCalls() {
      if (violations.length > 0) {
        throw new Error(`harness: calls to hosts outside the test process: ${violations.join(', ')}`);
      }
    },
  };
}

export type WalletMode = 'prf' | 'policy';

export interface WalletEnv {
  readonly mode: WalletMode;
  readonly store: MemoryKeyStore;
  readonly ledger: GrantLedger;
  readonly double: WebAuthnDouble;
  readonly gate: UnlockGate;
  readonly owner: OwnerKeyRecord;
  /** The PRF output the double returns (undefined in Policy_Mode). */
  readonly prfOutput: Uint8Array | undefined;
  /** Dependencies for `runIssuance`, wired to the harness. */
  readonly issuanceDeps: IssuanceDeps;
}

/** Creates a Wallet environment: store, WebAuthn double, gate, ledger and a set-up Owner. */
export async function createWalletEnv(harness: RegistryHarness, mode: WalletMode): Promise<WalletEnv> {
  const store = new MemoryKeyStore();
  const ledger = new GrantLedger();
  const prfOutput = mode === 'prf' ? deterministicPrf('e2e-prf') : undefined;
  const double = createWebAuthnDouble({
    rpId: WALLET_RP_ID,
    origin: WALLET_ORIGIN,
    ...(prfOutput !== undefined ? { prfOutput } : {}),
  });
  const clockMs = () => harness.clock.nowMs();

  const setup = await runSetup({
    port: double,
    store,
    clock: clockMs,
    origin: WALLET_ORIGIN,
    rpId: WALLET_RP_ID,
    checkPlatform: async () => ({ ok: true }),
  });
  if (!setup.ok) throw new Error(`harness: owner setup failed (${setup.error.code})`);
  if (setup.owner.mode !== mode) throw new Error(`harness: expected ${mode} mode, got ${setup.owner.mode}`);

  const gate = createUnlockGate({ port: double, store, ledger, clock: clockMs, origin: WALLET_ORIGIN });
  return {
    mode,
    store,
    ledger,
    double,
    gate,
    owner: setup.owner,
    prfOutput,
    issuanceDeps: {
      config: harness.walletConfig,
      fetch: harness.fetch,
      gate,
      ledger,
      store,
      clock: clockMs,
    },
  };
}
