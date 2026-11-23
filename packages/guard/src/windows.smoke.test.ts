// Opt-in Windows smoke test with the real fs, process runner and DPAPI.
// Run: $env:TTT_WINDOWS_SMOKE='1'; pnpm --filter @trick-or-trust/guard test
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFs, createProcess, createProcessRunner } from './adapters/index.js';
import { hardenStore, resolvePrincipals, verifyStore, type AclDeps } from './acl.js';
import { parseIcaclsAces, verifyAcl } from './core/acl.js';
import { createDpapi } from './dpapi.js';

const enabled = process.platform === 'win32' && process.env['TTT_WINDOWS_SMOKE'] === '1';

describe.skipIf(!enabled)('Windows smoke (real ACL and DPAPI)', () => {
  const fs = createFs();
  const proc = createProcess();
  const runner = createProcessRunner();
  const deps: AclDeps = { fs, proc, runner };
  let dir = '';

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ttt-smoke-'));
  });

  afterAll(async () => {
    if (dir !== '') {
      // Reset first so the removal is not blocked by the restricted ACL.
      const root = process.env['SystemRoot'] ?? 'C:\\Windows';
      await runner.run(`${root}\\System32\\icacls.exe`, [dir, '/reset', '/t', '/c'], { timeoutMs: 15000 });
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('hardens the folder, reads the ACL back and checks the inherited ACL of every file kind', async () => {
    const t0 = performance.now();
    expect(await hardenStore(deps, dir)).toEqual({ ok: true });
    const hardenMs = performance.now() - t0;
    const t1 = performance.now();
    expect(await verifyStore(deps, dir)).toEqual({ ok: true });
    const verifyMs = performance.now() - t1;
    console.log(`[smoke] hardenStore ${hardenMs.toFixed(0)} ms, verifyStore ${verifyMs.toFixed(0)} ms`);

    const atomicTemp = join(dir, '.agent-key.json.0123456789ab.tmp');
    const names = ['agent-key.json', 'binding.json', 'guard.log', 'retry-denials.json'];
    for (const name of names) await writeFile(join(dir, name), '{}', 'utf8');
    await fs.writeFileAtomic(join(dir, 'atomic.json'), '{}', 0o600);
    await writeFile(atomicTemp, '{}', 'utf8');

    const principals = await resolvePrincipals(deps);
    if (!principals.ok) throw new Error('principals not resolved');
    const read = async (path: string) => {
      const res = await runner.run(`${process.env['SystemRoot']}\\System32\\icacls.exe`, [path], { timeoutMs: 15000 });
      expect(res.code).toBe(0);
      return parseIcaclsAces(res.stdout, path);
    };
    const dirAces = await read(dir);
    const files = [];
    for (const name of [...names, 'atomic.json', atomicTemp.slice(dir.length + 1)]) {
      const aces = await read(join(dir, name));
      expect(aces.length).toBeGreaterThan(0);
      files.push(aces);
    }
    expect(
      verifyAcl({ dir: dirAces, files, userName: principals.userName, systemName: principals.systemName }),
    ).toEqual({ ok: true });
    // The known store files now exist, so the edge verifier covers them too.
    expect(await verifyStore(deps, dir)).toEqual({ ok: true });
  }, 120_000);

  it('protects and unprotects a test key and prints both timings', async () => {
    const dpapi = createDpapi(runner, process.env['SystemRoot']);
    const plain = Buffer.from('ttt-smoke-test-key-0123456789abcdef', 'utf8').toString('base64');
    const t0 = performance.now();
    const protectedKey = await dpapi.protect(plain);
    const protectMs = performance.now() - t0;
    expect(protectedKey.ok).toBe(true);
    if (!protectedKey.ok) return;
    expect(protectedKey.value).not.toBe(plain);
    const t1 = performance.now();
    const back = await dpapi.unprotect(protectedKey.value);
    const unprotectMs = performance.now() - t1;
    console.log(`[smoke] dpapi protect ${protectMs.toFixed(0)} ms, unprotect ${unprotectMs.toFixed(0)} ms`);
    expect(back).toEqual({ ok: true, value: plain });
  }, 60_000);
});
