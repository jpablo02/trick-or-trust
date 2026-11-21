import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Requirements 9.13, 13.1, 13.2, 13.8, 13.12, 14.8, 14.15.
// Build first: pnpm --filter @trick-or-trust/guard build

const here = dirname(fileURLToPath(import.meta.url));
const GUARD_BIN = resolve(here, '..', '..', 'dist', 'bin', 'guard.js');

/** The variables Kiro Crew passes to a hook command (Requirement 14.15). */
const CREW_ENV_ALLOW = [
  'PATH',
  'PATHEXT',
  'COMSPEC',
  'SYSTEMROOT',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'TEMP',
  'TMP',
  'KIROCREW_HOME',
] as const;

const HOOK_INPUT = JSON.stringify({ tool_name: 'Write File', tool_input: {} });
const SECRET_TOKEN = 'smoke-secret-token-1234567890';
const SECRET_CHAT = '987654321';

let work: string;
let cwd: string;
let envFile: string;

function crewEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of CREW_ENV_ALLOW) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  env['HOME'] = home;
  env['USERPROFILE'] = home;
  env['APPDATA'] = join(home, 'AppData', 'Roaming');
  env['LOCALAPPDATA'] = join(home, 'AppData', 'Local');
  env['TEMP'] = home;
  env['TMP'] = home;
  env['TTT_GUARD_ENV_FILE'] = envFile;
  return env;
}

function runGuard(args: readonly string[], env: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, [GUARD_BIN, ...args], {
    cwd,
    env,
    input: HOOK_INPUT,
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
  });
}

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'ttt-crew-smoke-'));
  cwd = join(work, 'gateway-cwd'); // stands in for C:\Windows\system32
  const home = join(work, 'home');
  envFile = join(work, 'cfg', 'guard.env');
  for (const dir of [cwd, home, join(work, 'cfg')]) mkdirSync(dir, { recursive: true });
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

describe('Crew runtime smoke: built guard binary', () => {
  it('has been built', () => {
    expect(existsSync(GUARD_BIN), 'run: pnpm --filter @trick-or-trust/guard build').toBe(true);
  });

  it('denies with exit 2, empty stdout and a stderr naming the missing variable, without leaking env file values', () => {
    // No TTT_RELAY_ORIGIN in the file.
    writeFileSync(
      envFile,
      [`TTT_TELEGRAM_BOT_TOKEN=${SECRET_TOKEN}`, `TTT_TELEGRAM_CHAT_ID=${SECRET_CHAT}`, 'TTT_WALLET_URL=https://wallet.example.test', ''].join('\n'),
    );

    const result = runGuard(['--assume-sensitive'], crewEnv(join(work, 'home')));

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('TTT_RELAY_ORIGIN');
    expect(result.stderr).not.toContain(SECRET_TOKEN);
    expect(result.stderr).not.toContain(SECRET_CHAT);
    expect(result.stderr).not.toContain('wallet.example.test');
    expect(result.stderr.length).toBeLessThanOrEqual(1024);
  });

  it('denies with exit 2 and empty stdout when the env file does not exist and nothing is configured', () => {
    const env = crewEnv(join(work, 'home'));
    env['TTT_GUARD_ENV_FILE'] = join(work, 'cfg', 'absent.env');

    const result = runGuard(['--assume-sensitive'], env);

    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('TTT_RELAY_ORIGIN');
  });
});

/** Gated: needs TTT_CREW_SMOKE=1 and a Kiro Crew install on PATH. */
function crewInstalled(): boolean {
  if (process.env['TTT_CREW_SMOKE'] !== '1') return false;
  const probe = spawnSync('kirocrew', ['--version'], { encoding: 'utf8', timeout: 15_000, shell: true, windowsHide: true });
  return probe.status === 0;
}

describe.skipIf(!crewInstalled())('Crew runtime smoke: installed Kiro Crew', () => {
  it('answers --version', () => {
    const probe = spawnSync('kirocrew', ['--version'], { encoding: 'utf8', timeout: 15_000, shell: true, windowsHide: true });
    expect(probe.status).toBe(0);
    expect(probe.stdout.trim().length).toBeGreaterThan(0);
  });
});
