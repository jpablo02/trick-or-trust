import { describe, expect, it } from 'vitest';
import { run } from './run.js';
import { HOME, ROOT, envText, guardEnvPath } from './testing/checks.js';
import { createFakeEnv, createFakeNet, createFakePorts } from './testing/fakes.js';
import { fakeTelegramToken } from './testing/secrets.js';

describe('public guard.env values do not hide catalog Fix_Lines', () => {
  it('prints the startRegistry Fix_Line with --online when TTT_WORKSPACE_ROOT contains trick-or-trust', async () => {
    const files = {
      [guardEnvPath]: envText({
        TTT_RELAY_ORIGIN: 'http://localhost:8788',
        TTT_WALLET_URL: 'http://localhost:5173',
        TTT_TELEGRAM_BOT_TOKEN: fakeTelegramToken(7),
        TTT_TELEGRAM_CHAT_ID: '123456789',
        TTT_WORKSPACE_ROOT: 'D:\\proyectos2026\\kiroween\\trick-or-trust',
        TTT_GUARD_DEV: '1',
      }),
    };
    const ports = createFakePorts({
      fsOptions: { platform: 'win32', homedir: HOME, files },
      gitOptions: { files: [] },
      net: createFakeNet({}, { kind: 'error' }),
      env: createFakeEnv({}),
    });
    const lines: string[] = [];
    await run({ argv: ['--online'], root: ROOT, ports, out: (l) => lines.push(l), err: (l) => lines.push(l) });
    const output = lines.join('\n');
    expect(output).toContain('Start the Registry: pnpm --filter @trick-or-trust/registry start');
  });
});
