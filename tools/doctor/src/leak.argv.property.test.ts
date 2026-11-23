import path from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { allChecks } from './checks/index.js';
import { run } from './run.js';
import { createFakeEnv, createFakePorts } from './testing/fakes.js';
import { HOME, ROOT, envText, guardEnvPath, registryEnvPath } from './testing/checks.js';
import { fakeGithubSecret, fakePrivateJwk, fakeTelegramToken } from './testing/secrets.js';

// Feature: doctor-command, Property 6: Secrets stay out of command lines and URLs
describe('secrets stay out of command lines and URLs property', () => {
  const seedArb = fc.integer({ min: 0, max: 0x7fffffff });

  it('records no secret in git arguments, process arguments or URLs, except the Telegram getMe path', async () => {
    /** Validates: Requirements 2.3, 2.4 */
    await fc.assert(
      fc.asyncProperty(seedArb, seedArb, seedArb, fc.boolean(), async (tokenSeed, ghSeed, keySeed, online) => {
        const token = fakeTelegramToken(tokenSeed);
        const ghSecret = fakeGithubSecret(ghSeed);
        const jwk = fakePrivateJwk(keySeed);
        const keyText = JSON.stringify(jwk);
        const secrets = [token, ghSecret, keyText, jwk.d as string];

        const guardEnv = envText({
          TTT_RELAY_ORIGIN: 'http://localhost:8788',
          TTT_WALLET_URL: 'http://localhost:5173',
          TTT_TELEGRAM_BOT_TOKEN: token,
          TTT_TELEGRAM_CHAT_ID: '12345',
          TTT_WORKSPACE_ROOT: ROOT,
          TTT_GUARD_DEV: '1',
        });
        const registryEnv = envText({ REGISTRY_KEY: keyText, GITHUB_CLIENT_SECRET: ghSecret });
        const leakyFile = `notes.txt`;
        const ports = createFakePorts({
          fsOptions: {
            platform: 'win32',
            homedir: HOME,
            files: {
              [guardEnvPath]: guardEnv,
              [registryEnvPath]: registryEnv,
              [path.win32.join(ROOT, leakyFile)]: `${keyText}\n${token}\n`,
            },
            dirs: [ROOT],
          },
          gitOptions: { files: [leakyFile, 'README.md'] },
          env: createFakeEnv({}),
        });
        ports.net.script('http://localhost:8787/registry-key', { kind: 'response', status: 200, body: '{}' });
        ports.net.script(`https://api.telegram.org/bot${token}/getMe`, { kind: 'response', status: 200 });

        const out: string[] = [];
        await run({
          argv: online ? ['--online'] : [],
          root: ROOT,
          ports,
          out: (l) => out.push(l),
          err: (l) => out.push(l),
          checks: allChecks,
        });

        const telegramUrl = `https://api.telegram.org/bot${token}/getMe`;
        const containsSecret = (text: string): boolean => secrets.some((s) => text.includes(s));

        for (const call of ports.git.calls) {
          if (call.some(containsSecret)) return false;
        }
        for (const call of ports.process.runCalls) {
          if (containsSecret(call.file) || call.args.some(containsSecret)) return false;
        }
        for (const url of ports.net.urls) {
          const parsed = new URL(url);
          if (url === telegramUrl) {
            if (parsed.hostname !== 'api.telegram.org' || parsed.search !== '' || parsed.hash !== '') return false;
            if (secrets.some((s) => s !== token && url.includes(s))) return false;
            continue;
          }
          if (containsSecret(url)) return false;
          if (containsSecret(decodeURIComponent(parsed.search))) return false;
        }
        if (!online) expect(ports.net.urls).toEqual([]);
        return true;
      }),
      { numRuns: 100 },
    );
  });
});
