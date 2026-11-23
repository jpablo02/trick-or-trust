import { describe, expect, it } from 'vitest';
import { envText, makeCtx, registryEnvPath, registryKeyAndDid, walletEnvPath } from '../testing/checks.js';
import { walletChecks } from './wallet.js';

const byId = (id: string) => {
  const c = walletChecks.find((x) => x.id === id);
  if (!c) throw new Error(id);
  return c;
};

const DID_FIX =
  'Copy the DID printed by gen-registry-key.mjs into apps/wallet/.env.local and restart the Wallet dev server.';

function setup(opts: {
  registry?: Record<string, string> | undefined;
  wallet?: Record<string, string> | undefined;
  ignored?: string[];
}) {
  const files: Record<string, string> = {};
  if (opts.registry) files[registryEnvPath] = envText(opts.registry);
  if (opts.wallet) files[walletEnvPath] = envText(opts.wallet);
  return makeCtx({ files, git: { files: [], ignored: opts.ignored ?? [] } });
}

describe('wallet checks', () => {
  it('env-exists: missing file fails with the copy fix (5.1)', async () => {
    const r = await byId('wallet.env-exists').run(setup({}).ctx);
    expect(r.status).toBe('fail');
    expect(r.fix).toBe('Copy apps/wallet/.env.example to apps/wallet/.env.local.');
    expect((await byId('wallet.env-exists').run(setup({ wallet: {} }).ctx)).status).toBe('ok');
  });

  it('env-ignored: ignored passes, not ignored fails (5.2)', async () => {
    const check = byId('wallet.env-ignored');
    expect((await check.run(setup({ ignored: ['apps/wallet/.env.local'] }).ctx)).status).toBe('ok');
    const r = await check.run(setup({}).ctx);
    expect(r.status).toBe('fail');
    expect(r.fix).toContain('apps/wallet/.env.local');
  });

  it('did: a matching DID passes and prints only ok, read end to end through shared reads', async () => {
    const { keyText, did } = registryKeyAndDid(3);
    const unquoted = setup({ registry: { REGISTRY_KEY: keyText }, wallet: { VITE_REGISTRY_DID: did } });
    const r = await byId('wallet.did').run(unquoted.ctx);
    expect(r).toEqual({ status: 'ok', detail: 'ok' });
    // single-quoted value, as some users write it
    const quoted = setup({ registry: { REGISTRY_KEY: `'${keyText}'` }, wallet: { VITE_REGISTRY_DID: did } });
    expect((await byId('wallet.did').run(quoted.ctx)).status).toBe('ok');
  });

  it('did: a mismatch prints the fixed message and fix, and neither DID (5.5)', async () => {
    const { keyText, did } = registryKeyAndDid(3);
    const other = registryKeyAndDid(4).did;
    const changed = did.slice(0, -1) + (did.endsWith('A') ? 'B' : 'A');
    for (const wrong of [other, changed]) {
      const r = await byId('wallet.did').run(
        setup({ registry: { REGISTRY_KEY: keyText }, wallet: { VITE_REGISTRY_DID: wrong } }).ctx,
      );
      expect(r.status).toBe('fail');
      expect(r.detail).toBe('VITE_REGISTRY_DID does not match REGISTRY_KEY');
      expect(r.fix).toBe(DID_FIX);
      expect(`${r.detail}${r.fix}`).not.toContain(did);
      expect(`${r.detail}${r.fix}`).not.toContain(wrong);
    }
  });

  it('did: missing VITE_REGISTRY_DID fails with the DID fix', async () => {
    const { keyText } = registryKeyAndDid(3);
    const r = await byId('wallet.did').run(setup({ registry: { REGISTRY_KEY: keyText }, wallet: {} }).ctx);
    expect(r.status).toBe('fail');
    expect(r.fix).toBe(DID_FIX);
  });

  it('did: unreadable Registry key fails with "Fix REGISTRY_KEY first." (5.9)', async () => {
    const { did } = registryKeyAndDid(3);
    const cases = [
      setup({ wallet: { VITE_REGISTRY_DID: did } }), // no registry file
      setup({ registry: { REGISTRY_KEY: 'nope' }, wallet: { VITE_REGISTRY_DID: did } }),
      setup({ registry: {}, wallet: { VITE_REGISTRY_DID: did } }),
    ];
    for (const c of cases) {
      const r = await byId('wallet.did').run(c.ctx);
      expect(r.status).toBe('fail');
      expect(r.fix).toBe('Fix REGISTRY_KEY first.');
    }
  });

  it('registry-origin: must equal the origin of PUBLIC_BASE_URL (5.7)', async () => {
    const check = byId('wallet.registry-origin');
    const ok = setup({
      registry: { PUBLIC_BASE_URL: 'http://localhost:8787' },
      wallet: { VITE_REGISTRY_ORIGIN: 'http://localhost:8787' },
    });
    expect((await check.run(ok.ctx)).status).toBe('ok');
    const bad = setup({
      registry: { PUBLIC_BASE_URL: 'http://localhost:8787' },
      wallet: { VITE_REGISTRY_ORIGIN: 'http://localhost:9999' },
    });
    const r = await check.run(bad.ctx);
    expect(r.status).toBe('fail');
    expect(r.fix).toContain('VITE_REGISTRY_ORIGIN');
  });

  it('demo-hosts: must list the Relay origin (5.8)', async () => {
    const check = byId('wallet.demo-hosts');
    const ok = setup({ wallet: { VITE_DEMO_HOSTS: 'http://x.test, http://localhost:8788' } });
    expect((await check.run(ok.ctx)).status).toBe('ok');
    const r = await check.run(setup({ wallet: { VITE_DEMO_HOSTS: 'http://x.test' } }).ctx);
    expect(r.status).toBe('fail');
    expect(r.fix).toContain('VITE_DEMO_HOSTS');
  });
});
