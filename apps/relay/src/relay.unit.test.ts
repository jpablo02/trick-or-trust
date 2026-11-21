import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import type { Config } from './config.js';

// Gap-filling unit tests for the Relay: store faults, entry point and exit code.
// Long-poll, 503 poll capacity and the generic 500 body are covered in app.test.ts.

const PKG_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_JS = join(PKG_DIR, 'dist', 'server.js');

const baseConfig: Config = {
  port: 1,
  allowedOrigins: [],
  rateLimitPerMinute: 10_000,
  maxChallenges: 1,
  maxPolls: 10,
};

const challengeBody = {
  challenge: { nonce: 'n', audience: 'a', purpose: 'p', expiresAt: 1_030_000 },
};

const post = (app: ReturnType<typeof createApp>, path: string, body: unknown) =>
  app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('store faults', () => {
  it('a failing id source answers a generic 500 and leaves no partial challenge entry', async () => {
    let fail = true;
    let calls = 0;
    const app = createApp({
      config: baseConfig, // capacity 1: a leaked partial entry would make the retry a 503
      clock: () => 1_000_000,
      random: (n) => {
        calls += 1;
        if (fail) throw new Error('disk on fire /secret/path');
        const out = new Uint8Array(n);
        new DataView(out.buffer).setUint32(0, calls);
        return out;
      },
      clientAddress: () => 'a',
    });
    const res = await post(app, '/v1/challenges', challengeBody);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).toBe('{"error":"internal_error"}');
    expect(text).not.toContain('secret');
    fail = false;
    const retry = await post(app, '/v1/challenges', challengeBody);
    expect(retry.status).toBe(201);
  });

  it('a failing id source on a binding offer answers 500 and stores nothing', async () => {
    let fail = true;
    const app = createApp({
      config: baseConfig,
      clock: () => 1_000_000,
      random: (n) => {
        if (fail) throw new Error('boom');
        return new Uint8Array(n).fill(9);
      },
      clientAddress: () => 'a',
    });
    // A valid did:jwk for an EC P-256 public key.
    const jwk = { kty: 'EC', crv: 'P-256', x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU', y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0' };
    const agentDid = `did:jwk:${Buffer.from(JSON.stringify(jwk)).toString('base64url')}`;
    const offer = { agentDid, pairingCode: 'A'.repeat(43) };
    const res = await post(app, '/v1/bindings', offer);
    expect(res.status).toBe(500);
    expect(await res.text()).toBe('{"error":"internal_error"}');
    fail = false;
    expect((await post(app, '/v1/bindings', offer)).status).toBe(201);
  });
});

describe('server entry point', () => {
  beforeAll(() => {
    const build = spawnSync('pnpm --filter @trick-or-trust/relay build', {
      cwd: PKG_DIR,
      shell: true,
      encoding: 'utf8',
    });
    expect(build.status, build.stdout + build.stderr).toBe(0);
  }, 180_000);

  it('build produces dist/server.js and dist/index.js', () => {
    expect(existsSync(SERVER_JS)).toBe(true);
    expect(existsSync(join(PKG_DIR, 'dist', 'index.js'))).toBe(true);
  });

  it.each([
    ['PORT', { PORT: 'not-a-port' }],
    ['RELAY_RATE_LIMIT_PER_MINUTE', { RELAY_RATE_LIMIT_PER_MINUTE: '0' }],
    ['RELAY_MAX_CHALLENGES', { RELAY_MAX_CHALLENGES: '999999999' }],
    ['RELAY_MAX_POLLS', { RELAY_MAX_POLLS: 'abc' }],
  ])('exits non-zero naming %s but not its value on bad configuration', (variable, env) => {
    const value = Object.values(env)[0] as string;
    const run = spawnSync(process.execPath, [SERVER_JS], {
      env: { ...process.env, PORT: '45999', ...env },
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`Invalid configuration: ${variable}`);
    expect(run.stderr).not.toContain(`${variable}=`);
    if (value.length > 1) expect(run.stderr).not.toContain(value);
    expect(run.stdout).not.toContain('listening');
  });
});
