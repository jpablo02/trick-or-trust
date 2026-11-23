// Feature: doctor-command, Property 5: No secret reaches the output
import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { run } from './run.js';
import { HOME, ROOT, envText, guardEnvPath, registryEnvPath, relayEnvPath, walletEnvPath } from './testing/checks.js';
import { createFakeAgent, createFakeEnv, createFakeNet, createFakePorts, createFakeProcess } from './testing/fakes.js';
import {
  fakeGithubSecret,
  fakePrivateJwk,
  fakePrivateJwkText,
  fakeTelegramToken,
} from './testing/secrets.js';

const WINDOW = 8;
const seedArb = fc.integer({ min: 0, max: 0x7fffffff });

/** Credential-like value: three dot-separated segments built at run time. */
function fakeCredential(seed: number): string {
  return [fakeGithubSecret(seed), fakeGithubSecret(seed + 1), fakeGithubSecret(seed + 2)].join('.');
}

interface Secrets {
  readonly jwk: string;
  readonly jwkD: string;
  readonly agentJwk: string;
  readonly agentD: string;
  readonly gh: string;
  readonly token: string;
  readonly credential: string;
}

function buildSecrets(seed: number): Secrets {
  const jwk = fakePrivateJwk(seed);
  const agent = fakePrivateJwk(seed + 3);
  return {
    jwk: fakePrivateJwkText(seed),
    jwkD: String(jwk.d),
    agentJwk: fakePrivateJwkText(seed + 3),
    agentD: String(agent.d),
    gh: fakeGithubSecret(seed + 10),
    token: fakeTelegramToken(seed + 20),
    credential: fakeCredential(seed + 30),
  };
}

function windowsOf(value: string): string[] {
  const out: string[] = [];
  for (let i = 0; i + WINDOW <= value.length; i++) out.push(value.slice(i, i + WINDOW));
  return out;
}

async function runDoctor(s: Secrets): Promise<string> {
  const p = path.win32;
  const guardLog = p.join(HOME, 'guard-decisions.log');
  const agentStore = p.join(HOME, 'agent-store.json');
  const hooksPath = p.join(HOME, '.kiro/crew/hooks.json');
  const gatewayLog = p.join(HOME, '.kiro/crew/gateway.log');
  const trackedWithToken = 'notes/token.txt';
  const trackedWithJwk = 'notes/key.json';
  const trackedWithGh = 'notes/github.cfg';
  const trackedExample = 'apps/registry/.env.example';

  const files: Record<string, string> = {
    [registryEnvPath]: envText({
      REGISTRY_KEY: s.jwk,
      GITHUB_CLIENT_ID: s.gh.slice(0, 20),
      GITHUB_CLIENT_SECRET: s.gh,
      PUBLIC_BASE_URL: `http://localhost:8787/${s.credential}`,
      REGISTRY_ALLOWED_ORIGINS: `http://localhost:5173,${s.token}`,
    }),
    [walletEnvPath]: envText({
      VITE_REGISTRY_ORIGIN: `http://localhost:8787/${s.token}`,
      VITE_REGISTRY_DID: `did:jwk:${s.agentD}`,
      VITE_DEMO_HOSTS: s.credential,
    }),
    [relayEnvPath]: envText({ RELAY_ALLOWED_ORIGINS: `http://localhost:5173,${s.gh}` }),
    [guardEnvPath]: envText({
      TTT_RELAY_ORIGIN: 'http://localhost:8788',
      TTT_WALLET_URL: `http://localhost:5173/${s.credential}`,
      TTT_TELEGRAM_BOT_TOKEN: s.token,
      TTT_TELEGRAM_CHAT_ID: '12345',
      TTT_WORKSPACE_ROOT: `C:\\work\\${s.gh}`,
    }),
    [p.join(ROOT, 'apps/registry/.env.example')]: `REGISTRY_KEY=${s.jwk}\n`,
    [`${ROOT}/${trackedExample}`]: `REGISTRY_KEY=${s.jwk}\nTOKEN=${s.token}\n`,
    [`${ROOT}/${trackedWithToken}`]: `bot ${s.token} and ${s.credential}\n`,
    [`${ROOT}/${trackedWithJwk}`]: `${s.agentJwk}\n`,
    [`${ROOT}/${trackedWithGh}`]: `client_secret=${s.gh}\n`,
    [hooksPath]: JSON.stringify({
      hooks: [
        {
          id: s.gh,
          name: s.token,
          event: 'PreToolUse',
          matcher: s.gh,
          command: `node "C:\\elsewhere\\guard.js" ${s.token} ${s.jwk}`,
          timeout: 300,
          enabled: s.credential,
        },
        {
          id: 'x',
          name: s.credential,
          event: 'PreToolUse',
          matcher: s.token,
          command: `ttt-guard ${s.agentJwk}`,
          timeout: 300,
          enabled: true,
        },
      ],
    }),
    [gatewayLog]: `12:00:00 INFO gw [PID 4242]: started ${s.token} ${s.jwk} ${s.credential}\n`,
    [agentStore]: s.agentJwk,
    [guardLog]:
      JSON.stringify({ at: 1_700_000_000_000, decision: 'allow', tool: s.gh, challengeId: s.credential, reason: s.token }) +
      '\n' +
      JSON.stringify({ at: 1_700_000_001_000, decision: 'deny', tool: s.token, challengeId: s.gh, reason: s.jwk }) +
      '\n' +
      JSON.stringify({ at: 1_700_000_002_000, decision: 'allow', tool: s.agentD, challengeId: s.gh, reason: s.jwk }) +
      '\n',
  };

  const registryUrl = 'http://localhost:8787/registry-key';
  const net = createFakeNet(
    { [registryUrl]: { kind: 'response', status: 200, body: `{"did": ${s.jwk} ${s.token}` } },
    { kind: 'throw', secret: `${s.token} ${s.jwk} ${s.gh} ${s.credential}` },
  );

  const ports = createFakePorts({
    fsOptions: { platform: 'win32', homedir: HOME, files, dirs: [`C:\\work\\${s.gh}`], mtimes: { [hooksPath]: 2_000, [gatewayLog]: 1_000 } },
    gitOptions: {
      files: [trackedExample, trackedWithToken, trackedWithJwk, trackedWithGh],
      ignored: [],
    },
    net,
    process: createFakeProcess({ alive: { 4242: true } }),
    env: createFakeEnv({ TTT_GUARD_LOG: guardLog, TTT_AGENT_STORE: agentStore }),
    agent: createFakeAgent({ keyReadable: true, binding: 'valid', protection: 'strong', expires: '2030-01-01' }),
  });

  const captured: string[] = [];
  await run({
    argv: ['--online'],
    root: ROOT,
    ports,
    out: (line) => captured.push(line),
    err: (line) => captured.push(line),
  });
  return captured.join('\n');
}

describe('Property 5: No secret reaches the output', () => {
  it('prints no 8-character substring of any injected secret in a full --online run', async () => {
    // **Validates: Requirements 2.1, 2.2, 2.5, 2.6, 4.4, 5.3, 7.6, 8.7, 15.3**
    await fc.assert(
      fc.asyncProperty(seedArb, async (seed) => {
        const s = buildSecrets(seed);
        const output = await runDoctor(s);
        expect(output.length).toBeGreaterThan(0);
        for (const value of [s.jwk, s.jwkD, s.agentJwk, s.agentD, s.gh, s.token, s.credential]) {
          for (const w of windowsOf(value)) {
            expect(output.includes(w), `output leaked a window of a secret`).toBe(false);
          }
        }
      }),
      { numRuns: 100 },
    );
  }, 120_000);
});
