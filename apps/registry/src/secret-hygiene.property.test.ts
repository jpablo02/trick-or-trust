// Feature: registry, Property 22: Secrets never appear in responses or logs
// **Validates: Requirements 1.5, 5.7**
import { exportJWK, generateKeyPair } from 'jose';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import type { Deps } from './deps.js';
import type { GitHubClient } from './github.js';
import { InMemoryStore } from './memory-store.js';
import { createRateLimiter } from './rate-limit.js';
import {
  buildProof,
  createTestWallet,
  fetchNonce,
  redeemCode,
  requestCredential,
} from './test-wallet.js';

const hex = (min: number, max: number) =>
  fc.stringMatching(new RegExp(`^[0-9a-f]{${min},${max}}$`));

const secretsArb = fc.record({
  clientSecret: hex(16, 32).map((s) => `ghsecret_${s}`),
  code: hex(16, 32).map((s) => `precode_${s}`),
  bogusToken: hex(16, 32).map((s) => `bogustok_${s}`),
});

/** Serializes status line, headers and body of a response. */
async function dump(res: Response): Promise<string> {
  const headers = [...res.headers.entries()].map(([k, v]) => `${k}: ${v}`).join('\n');
  return `${res.status}\n${headers}\n${await res.text()}`;
}

describe('Property 22: secrets never appear in responses or logs', () => {
  it('never leaks the private key, client secret, tokens or codes outside their intended response', async () => {
    await fc.assert(
      fc.asyncProperty(secretsArb, async ({ clientSecret, code, bogusToken }) => {
        const { privateKey } = await generateKeyPair('ES256', { extractable: true });
        const jwk = await exportJWK(privateKey);
        const privateD = jwk.d as string;
        const loaded = loadConfig({
          REGISTRY_KEY: JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }),
          GITHUB_CLIENT_ID: 'id',
          GITHUB_CLIENT_SECRET: clientSecret,
          PUBLIC_BASE_URL: 'https://registry.example',
        });
        if (!loaded.ok) throw new Error('config failed');
        const config = loaded.value;

        const now = 1_700_000_000_000;
        const clock = () => now;
        let counter = 0;
        const store = new InMemoryStore(clock, { maxEntries: 50, maxNonces: 30 });
        // A GitHub client whose failure message carries every secret, to prove errors are not echoed.
        const github: GitHubClient = {
          authorizeUrl: (state, redirectUri) =>
            `https://github.example/authorize?state=${state}&redirect_uri=${encodeURIComponent(redirectUri)}`,
          fetchProfile: () => Promise.reject(new Error(`boom ${clientSecret} ${privateD} ${code}`)),
        };
        const deps: Deps = {
          config,
          clock,
          random: (n) => {
            counter += 1;
            return new Uint8Array(n).map((_, i) => (counter * 31 + i * 7 + Math.floor(counter / 256)) % 256);
          },
          store,
          github,
          rateLimiter: createRateLimiter(clock, { limit: 1000, windowMs: 60_000, maxClients: 10 }),
          clientAddress: () => '203.0.113.1',
        };
        const logs: string[] = [];
        const app = createApp(deps, { log: (line) => logs.push(line) });

        const always = [privateD, clientSecret]; // never in any response or log
        const errors: string[] = []; // dumps of error responses
        const others: string[] = []; // dumps of non-token, non-error responses
        let accessToken = '';

        // Token flow: error first (wrong grant type echoing the code), then success.
        const badGrant = await app.request('/token', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'password', 'pre-authorized_code': code }).toString(),
        });
        errors.push(await dump(badGrant));

        await store.putPreAuthCode({ code, sid: 's', name: 'Owner', expiresAt: now + 300_000 });
        const tokenRes = await redeemCode(app, code);
        const tokenText = await tokenRes.clone().text();
        const tokenDump = await dump(tokenRes);
        expect(tokenRes.status).toBe(200);
        accessToken = (JSON.parse(tokenText) as { access_token: string }).access_token;

        const replay = await redeemCode(app, code);
        errors.push(await dump(replay));

        // Nonce and credential flows.
        const nonce = await fetchNonce(app);
        const wallet = await createTestWallet();
        const proof = await buildProof(wallet, { audience: config.baseUrl, now, nonce });
        const ok = await requestCredential(app, { accessToken, proof });
        expect(ok.status).toBe(200);
        others.push(await dump(ok));

        errors.push(await dump(await requestCredential(app, { accessToken: bogusToken, proof })));
        errors.push(await dump(await requestCredential(app, { accessToken, proof }))); // consumed token
        errors.push(await dump(await requestCredential(app, {})));

        // Sign-in flow with a failing GitHub exchange.
        const start = await app.request('/auth/github');
        const cookie = (start.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
        const state = new URL(start.headers.get('location') ?? 'https://x.example/').searchParams.get('state');
        others.push(await dump(start));
        errors.push(
          await dump(
            await app.request(`/auth/github/callback?code=${code}&state=${state}`, { headers: { cookie } }),
          ),
        );
        errors.push(await dump(await app.request(`/auth/github/callback?code=${code}&state=nope`)));

        // Public documents and 404/405.
        others.push(await dump(await app.request('/registry-key')));
        others.push(await dump(await app.request('/.well-known/openid-credential-issuer')));
        others.push(await dump(await app.request('/.well-known/oauth-authorization-server')));
        others.push(await dump(await app.request('/')));
        errors.push(await dump(await app.request('/missing')));
        errors.push(await dump(await app.request('/token')));

        const everything = [tokenDump, ...errors, ...others];
        for (const text of everything) for (const s of always) expect(text).not.toContain(s);
        for (const line of logs) for (const s of [...always, code, accessToken, bogusToken]) {
          expect(line).not.toContain(s);
        }
        // Tokens and codes appear only in their intended response (the token response, for the token).
        for (const text of [...errors, ...others]) {
          for (const s of [code, accessToken]) expect(text).not.toContain(s);
        }
        expect(tokenDump).not.toContain(code);
        expect(logs.length).toBeGreaterThan(0);
      }),
      { numRuns: 100 },
    );
  }, 120_000);
});
