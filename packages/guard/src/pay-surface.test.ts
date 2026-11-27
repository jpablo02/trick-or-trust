// agent-payments task 3.3: the store files, the known variable names and the exports the pay tool reuses.
// The Guard's path check and mention check must deny calls that reach or name the new pay files.
import { describe, expect, it } from 'vitest';
import { hardenStore, STORE_FILES } from './acl.js';
import { CONFIG_VARIABLES, loadGuardConfig, mergeConfigSources } from './config/index.js';
import * as guard from './index.js';
import { mentionCheck, pathCheck, type StoreCheckCtx } from './store-guard.js';
import { createFakeProcess, createFakeRunner, createMemoryFs, createVirtualClock } from './testing/index.js';

// The last two are written by the gatekeeper spec (task 5.2): the owner's person credential and the revocation cache.
const PAY_FILES = [
  'pay-key.json',
  'mandates.json',
  'payment-spend.json',
  'payment-spend.lock',
  'person.json',
  'revocation-cache.json',
] as const;

describe('STORE_FILES', () => {
  it('lists the Guard files, then the pay files, in this order', () => {
    expect([...STORE_FILES]).toEqual([
      'agent-key.json',
      'binding.json',
      'guard.log',
      'retry-denials.json',
      'pay-key.json',
      'mandates.json',
      'payment-spend.json',
      'payment-spend.lock',
      'person.json',
      'revocation-cache.json',
    ]);
  });

  it('hardenStore covers the pay files that exist and skips the missing ones', async () => {
    const dir = 'C:\\Users\\bob\\.trick-or-trust\\agent';
    const fs = createMemoryFs({ platform: 'win32' });
    fs.seedDir(dir);
    fs.seedFile(`${dir}\\mandates.json`, '{}');
    fs.seedFile(`${dir}\\payment-spend.lock`, '');
    const runner = createFakeRunner((call) => {
      if (call.file.endsWith('whoami.exe')) return { code: 0, stdout: '"PC\\bob","S-1-5-21-1-2-3-1001"\r\n', timedOut: false };
      return { code: 0, stdout: '', timedOut: false };
    });
    const proc = createFakeProcess({ env: { SystemRoot: 'C:\\Windows' } });
    expect(await hardenStore({ fs, proc, runner }, dir)).toEqual({ ok: true });
    const targets = [...new Set(runner.calls.filter((c) => c.file.endsWith('icacls.exe')).map((c) => c.args[0]))];
    expect(targets).toEqual([dir, `${dir}\\mandates.json`, `${dir}\\payment-spend.lock`]);
  });
});

describe('known variable names', () => {
  it('pins CONFIG_VARIABLES, including the two pay variables', () => {
    expect([...CONFIG_VARIABLES]).toEqual([
      'TTT_RELAY_ORIGIN',
      'TTT_WALLET_URL',
      'TTT_TELEGRAM_BOT_TOKEN',
      'TTT_TELEGRAM_CHAT_ID',
      'TTT_AGENT_STORE',
      'TTT_GUARD_POLICY',
      'TTT_GUARD_REVOCATIONS',
      'TTT_GUARD_LOG',
      'TTT_WORKSPACE_ROOT',
      'TTT_GUARD_DEV',
      'TTT_GUARD_RETRY_COOLDOWN',
      'TTT_GUARD_DENIAL_BURST',
      'TTT_PAY_APPROVAL_SECONDS',
      'TTT_PAY_TOOL_TIMEOUT_SECONDS',
    ]);
  });

  it('the Guard config is the same with or without the pay variables, whatever their value', () => {
    const base = {
      TTT_RELAY_ORIGIN: 'https://relay.example',
      TTT_WALLET_URL: 'https://wallet.example',
      TTT_TELEGRAM_BOT_TOKEN: '123:abc',
      TTT_TELEGRAM_CHAT_ID: '42',
    };
    const without = loadGuardConfig(base, '/work');
    for (const value of ['', '0', '120', 'not a number', '-5']) {
      const merged = mergeConfigSources({ TTT_PAY_APPROVAL_SECONDS: value }, (n) =>
        n === 'TTT_PAY_TOOL_TIMEOUT_SECONDS' ? value : undefined,
      );
      expect(loadGuardConfig({ ...base, ...merged }, '/work')).toEqual(without);
    }
  });
});

describe('exports reused by the pay tool', () => {
  it('index.ts exports every name listed in the design', () => {
    const lib = guard as Record<string, unknown>;
    for (const name of [
      'askOwner',
      'hardenStore',
      'verifyStore',
      'createDpapi',
      'loadDenials',
      'recordDenial',
      'canonicalJson',
      'isPaused',
      'isCoolingDown',
      'causeOf',
      'insideGitWorkTree',
    ]) {
      expect(typeof lib[name], name).toBe('function');
    }
    expect(guard.COOLDOWN_CODES).toEqual([
      'owner_no_answer',
      'owner_declined',
      'signature_mismatch',
      'response_expired',
      'response_mismatch',
      'response_rejected',
    ]);
    expect(guard.STORE_DIR_MODE).toBe(0o700);
    expect(guard.STORE_FILE_MODE).toBe(0o600);
    expect(guard.STORE_FILES).toBe(STORE_FILES);
  });
});

const STORE = 'C:\\Users\\me\\.trick-or-trust\\agent';
function world() {
  const fs = createMemoryFs({ platform: 'win32', cwd: 'C:\\work' });
  fs.seedFile(`${STORE}\\agent-key.json`, '{}');
  for (const name of PAY_FILES) fs.seedFile(`${STORE}\\${name}`, '{}');
  fs.seedFile('C:\\work\\a.txt', 'x');
  fs.seedJunction('C:\\J', STORE);
  const clock = createVirtualClock();
  return (toolName: string, toolInput: unknown): StoreCheckCtx => ({
    fs,
    clock,
    env: { USERPROFILE: 'C:\\Users\\me' },
    storeDir: STORE,
    toolName,
    toolInput,
  });
}

describe('the Guard protects the pay files', () => {
  it.each(PAY_FILES)('pathCheck denies reads that reach %s', async (name) => {
    const ctx = world();
    for (const path of [`${STORE}\\${name}`, `~/.trick-or-trust/agent/${name}`, `C:\\J\\${name}`, `c:/users/me/.TRICK-OR-TRUST/agent/${name}`]) {
      expect((await pathCheck(ctx('fs_read', { path }))).allow, path).toBe(false);
    }
    expect((await pathCheck(ctx('fs_read', { path: `C:\\work\\${name}` }))).allow).toBe(true);
  });

  it.each(PAY_FILES)('mentionCheck denies shell text that names %s', async (name) => {
    const ctx = world();
    for (const command of [`type ${STORE}\\${name}`, `cat ~/.trick-or-trust/agent/${name}`, `type C:\\J\\${name}`]) {
      expect((await mentionCheck(ctx('shell', { command }))).allow, command).toBe(false);
    }
    expect((await mentionCheck(ctx('shell', { command: 'dir C:\\work' }))).allow).toBe(true);
  });

  it('pathCheck denies a glob that can match the pay files', async () => {
    const ctx = world();
    expect((await pathCheck(ctx('glob', { pattern: 'C:\\Users\\me\\**\\payment-spend.*' }))).allow).toBe(false);
  });
});
