// Feature: agent-payments, Property 20: no secret in any output.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { PAY_KEY_FILE } from '../pay-key.js';
import { aclRunner, createCommandWorld } from '../testing/cli-world.js';
import { createFakeDpapi } from '../testing/fake-dpapi.js';
import { containsSecret, encodingsOf } from '../testing/secret-scan.js';
import { runKeygen } from './keygen.js';

// A valid secp256k1 key: 32 random bytes, first byte below 0x80 so the value is always under the curve order and not zero.
const keyArb = fc
  .uint8Array({ minLength: 32, maxLength: 32 })
  .filter((bytes) => (bytes[0] ?? 0) > 0 && (bytes[0] ?? 0) < 0x80)
  .map((bytes) => `0x${Buffer.from(bytes).toString('hex')}` as `0x${string}`);

type Scenario = 'ok' | 'existing' | 'write_fails' | 'dpapi_fails' | 'git';

async function run(key: `0x${string}`, platform: 'posix' | 'win32', scenario: Scenario) {
  const store = platform === 'win32' ? 'C:\\Users\\bob\\agent' : '/home/bob/agent';
  const dpapi = createFakeDpapi();
  const world = createCommandWorld({
    platform,
    env: { TTT_AGENT_STORE: scenario === 'git' ? '/work/proj/store' : store, SystemRoot: 'C:\\Windows' },
    ...(platform === 'win32' ? { dpapi, runner: aclRunner() } : {}),
  });
  if (scenario === 'git') world.fs.seed('/work/proj/.git', 'gitdir');
  if (scenario === 'write_fails') world.fs.failWhen((operation) => operation === 'create');
  if (scenario === 'dpapi_fails') dpapi.failWith('dpapi_failed');
  if (scenario === 'existing') {
    expect(await runKeygen(world.deps, { generate: () => key })).toBe(0);
    world.collected.stdout.length = 0;
  }
  await runKeygen(world.deps, { generate: () => key });
  return world;
}

describe('Feature: agent-payments, Property 20: keygen never shows the key', () => {
  it('scans stdout, stderr and every file but the key file for every encoding of the key', async () => {
    await fc.assert(
      fc.asyncProperty(
        keyArb,
        fc.constantFrom<'posix' | 'win32'>('posix', 'win32'),
        fc.constantFrom<Scenario>('ok', 'existing', 'write_fails', 'dpapi_fails', 'git'),
        async (key, platform, scenario) => {
          const { collected, fs } = await run(key, platform, scenario);
          expect(containsSecret(collected.stdout.join(''), key)).toBe(false);
          expect(containsSecret(collected.stderr.join(''), key)).toBe(false);
          for (const [path, file] of fs.files) {
            if (path.endsWith(PAY_KEY_FILE)) continue;
            expect(containsSecret(`${path}\n${file.data}`, key), path).toBe(false);
          }
          expect(containsSecret(fs.log.join('\n'), key)).toBe(false);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('the scanner itself finds each encoding (so a clean result means something)', () => {
    const key = `0x${'ab'.repeat(32)}`;
    const { hex, exact } = encodingsOf(key);
    for (const form of [...hex, ...exact]) expect(containsSecret(`before ${form} after`, key)).toBe(true);
  });

  it('the key is only in the key file: V1 holds it, V2 holds only the protected blob', async () => {
    await fc.assert(
      fc.asyncProperty(keyArb, async (key) => {
        const posix = await run(key, 'posix', 'ok');
        expect(containsSecret(posix.fs.text(`/home/bob/agent/${PAY_KEY_FILE}`) ?? '', key)).toBe(true);
        const win = await run(key, 'win32', 'ok');
        const text = win.fs.text(`C:\\Users\\bob\\agent\\${PAY_KEY_FILE}`) ?? '';
        expect(text).toContain('"blob"');
        expect(text).not.toContain('privateKey');
      }),
      { numRuns: 100 },
    );
  });
});
