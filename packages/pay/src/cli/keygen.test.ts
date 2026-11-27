import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { parsePayKeyFile, PAY_KEY_FILE } from '../pay-key.js';
import { createFakeDpapi } from '../testing/fake-dpapi.js';
import { aclRunner, createCommandWorld } from '../testing/cli-world.js';
import { containsSecret } from '../testing/secret-scan.js';
import { KEYGEN_MESSAGES, runKeygen } from './keygen.js';

const POSIX_STORE = '/home/bob/agent';
const WIN_STORE = 'C:\\Users\\bob\\agent';
const posix = (extra: Record<string, string> = {}) => createCommandWorld({ env: { TTT_AGENT_STORE: POSIX_STORE, ...extra } });
const win = (over: { dpapi?: boolean; runner?: boolean } = {}) => {
  const dpapi = createFakeDpapi();
  const world = createCommandWorld({
    platform: 'win32',
    env: { TTT_AGENT_STORE: WIN_STORE, SystemRoot: 'C:\\Windows' },
    ...(over.dpapi === false ? {} : { dpapi }),
    ...(over.runner === false ? {} : { runner: aclRunner() }),
  });
  return { ...world, dpapi };
};

describe('ttt-pay keygen', () => {
  it('writes a V1 file with mode 0600 on POSIX and prints the address, a fixed line and the faucet hint', async () => {
    const { deps, fs, collected } = posix();
    expect(await runKeygen(deps)).toBe(0);
    const file = fs.files.get(`${POSIX_STORE}/${PAY_KEY_FILE}`);
    expect(file?.mode).toBe(0o600);
    const parsed = parsePayKeyFile(file?.data);
    expect(parsed?.v).toBe(1);
    if (parsed?.v !== 1) throw new Error('expected V1');
    expect(privateKeyToAccount(parsed.privateKey).address).toBe(parsed.address);
    expect(collected.stdout.join('')).toBe(
      `Payment key created. Payer_Address: ${parsed.address}\n${KEYGEN_MESSAGES.confirmation}\n${KEYGEN_MESSAGES.fundHint}\n`,
    );
    expect(collected.stdout.join('')).toContain('test USDC');
    expect(collected.stdout.join('')).toContain('Base Sepolia');
    expect(collected.stderr).toEqual([]);
  });

  it('leaves an existing key untouched, prints its address and exits 0', async () => {
    const { deps, fs, collected } = posix();
    expect(await runKeygen(deps)).toBe(0);
    const before = fs.text(`${POSIX_STORE}/${PAY_KEY_FILE}`);
    const address = parsePayKeyFile(before)?.address;
    fs.log.length = 0;
    collected.stdout.length = 0;
    expect(await runKeygen(deps)).toBe(0);
    expect(fs.text(`${POSIX_STORE}/${PAY_KEY_FILE}`)).toBe(before);
    expect(fs.log.filter((l) => /^(write|create|append|remove|mkdirp) /.test(l))).toEqual([]);
    expect(collected.stdout.join('')).toContain(`already exists and was left untouched. Payer_Address: ${address}`);
  });

  it('does not replace a key that appears between the check and the write', async () => {
    const { deps, fs, collected } = posix();
    const rival = `{"v":1,"address":"0x${'1'.repeat(40)}","privateKey":"0x${'2'.repeat(64)}"}\n`;
    const real = fs.createExclusive.bind(fs);
    fs.createExclusive = async (path, data, mode) => {
      fs.seed(path, rival);
      return real(path, data, mode);
    };
    expect(await runKeygen(deps)).toBe(0);
    expect(fs.text(`${POSIX_STORE}/${PAY_KEY_FILE}`)).toBe(rival);
    expect(collected.stdout.join('')).toContain(`0x${'1'.repeat(40)}`);
  });

  it('refuses an existing file that is not a valid key and changes nothing', async () => {
    const { deps, fs, collected } = posix();
    fs.seed(`${POSIX_STORE}/${PAY_KEY_FILE}`, 'garbage');
    expect(await runKeygen(deps)).toBe(1);
    expect(fs.text(`${POSIX_STORE}/${PAY_KEY_FILE}`)).toBe('garbage');
    expect(collected.stderr.join('')).toBe(`${KEYGEN_MESSAGES.invalidKey}\n`);
  });

  it('refuses inside a Git work tree, creates nothing and shows no path', async () => {
    const { deps, fs, collected } = createCommandWorld({ env: { TTT_AGENT_STORE: '/work/proj/store' } });
    fs.seed('/work/proj/.git', 'gitdir');
    expect(await runKeygen(deps)).toBe(1);
    expect([...fs.files.keys()].filter((p) => p.endsWith(PAY_KEY_FILE))).toEqual([]);
    expect(fs.log.filter((l) => /^(write|create|mkdirp) /.test(l))).toEqual([]);
    expect(collected.stderr.join('')).toBe(`${KEYGEN_MESSAGES.gitRefused}\n`);
    expect(collected.all()).not.toContain('proj');
  });

  it('on Windows writes a V2 file: DPAPI first, then the exclusive create, and checks the store', async () => {
    const { deps, fs, collected, dpapi } = win();
    expect(await runKeygen(deps)).toBe(0);
    expect(dpapi.protectCalls).toBe(1);
    const parsed = parsePayKeyFile(fs.text(`${WIN_STORE}\\${PAY_KEY_FILE}`));
    expect(parsed?.v).toBe(2);
    expect(collected.stdout.join('')).toContain(`Payer_Address: ${parsed?.address}`);
    expect(collected.stderr).toEqual([]);
  });

  it('on Windows without DPAPI writes nothing and says why with a fixed code', async () => {
    const { deps, fs, collected } = win({ dpapi: false, runner: false });
    expect(await runKeygen(deps)).toBe(1);
    expect(fs.files.size).toBe(0);
    expect(collected.stderr.join('')).toBe('Could not create the payment key (dpapi_unsupported). No key file was written.\n');
  });

  it('on Windows a DPAPI failure writes nothing', async () => {
    const { deps, fs, collected, dpapi } = win();
    dpapi.failWith('dpapi_failed');
    expect(await runKeygen(deps)).toBe(1);
    expect(fs.files.size).toBe(0);
    expect(collected.stderr.join('')).toContain('(dpapi_failed)');
  });

  it('a write failure prints a fixed message with the short cause code only', async () => {
    const { deps, fs, collected } = posix();
    fs.failWhen((operation) => operation === 'create');
    expect(await runKeygen(deps)).toBe(1);
    expect(collected.stderr.join('')).toBe('Could not write the payment key (EIO). No key file was left behind.\n');
    expect(collected.all()).not.toContain(POSIX_STORE);
  });

  it('a generator that returns a bad key fails with a fixed code', async () => {
    const { deps, fs, collected } = posix();
    expect(await runKeygen(deps, { generate: () => '0x12' })).toBe(1);
    expect(fs.files.size).toBe(0);
    expect(collected.stderr.join('')).toContain('(key_failed)');
  });

  it('uses a fresh key each time (viem generator)', async () => {
    const a = posix();
    const b = posix();
    await runKeygen(a.deps);
    await runKeygen(b.deps);
    expect(a.fs.text(`${POSIX_STORE}/${PAY_KEY_FILE}`)).not.toBe(b.fs.text(`${POSIX_STORE}/${PAY_KEY_FILE}`));
    expect(generatePrivateKey()).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it('never puts the key in the output (default generator)', async () => {
    const { deps, fs, collected } = posix();
    await runKeygen(deps);
    const key = (parsePayKeyFile(fs.text(`${POSIX_STORE}/${PAY_KEY_FILE}`)) as { privateKey: string }).privateKey;
    expect(containsSecret(collected.all(), key)).toBe(false);
  });
});
