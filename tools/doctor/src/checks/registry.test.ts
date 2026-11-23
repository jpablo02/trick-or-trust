import { describe, expect, it } from 'vitest';
import { envText, makeCtx, registryEnvPath, registryKeyAndDid } from '../testing/checks.js';
import { fakeGithubSecret, fakePrivateJwk } from '../testing/secrets.js';
import { registryChecks } from './registry.js';

const byId = (id: string) => {
  const c = registryChecks.find((x) => x.id === id);
  if (!c) throw new Error(id);
  return c;
};

const KEY_FIX =
  'Run "node scripts/gen-registry-key.mjs" and paste the key line into apps/registry/.env.';

function goodEnv(): Record<string, string> {
  return {
    REGISTRY_KEY: registryKeyAndDid().keyText,
    GITHUB_CLIENT_ID: 'Iv1.0123456789abcdef',
    GITHUB_CLIENT_SECRET: fakeGithubSecret(7),
    PUBLIC_BASE_URL: 'http://localhost:8787',
    REGISTRY_ALLOWED_ORIGINS: 'http://localhost:5173',
  };
}

function withEnv(values: Record<string, string>, git = { files: [] as string[], ignored: ['apps/registry/.env'] }) {
  return makeCtx({ files: { [registryEnvPath]: envText(values) }, git });
}

describe('registry checks', () => {
  it('passes every check for a valid file', async () => {
    const { ctx } = withEnv(goodEnv());
    for (const c of registryChecks) expect((await c.run(ctx)).status, c.id).toBe('ok');
  });

  it('env-exists: missing file fails with the copy fix (4.1)', async () => {
    const { ctx } = makeCtx();
    const r = await byId('registry.env-exists').run(ctx);
    expect(r.status).toBe('fail');
    expect(r.fix).toBe('Copy apps/registry/.env.example to apps/registry/.env.');
  });

  it('env-ignored: ignored passes, not ignored and unknown fail (4.2)', async () => {
    const check = byId('registry.env-ignored');
    expect((await check.run(withEnv(goodEnv()).ctx)).status).toBe('ok');
    const notIgnored = await check.run(withEnv(goodEnv(), { files: [], ignored: [] }).ctx);
    expect(notIgnored.status).toBe('fail');
    expect(notIgnored.fix).toContain('apps/registry/.env');
    const unknown = await check.run(makeCtx({ files: { [registryEnvPath]: '' }, git: {} }).ctx);
    expect(unknown.status).toBe('fail');
  });

  it('key: format failures print only a fixed message and the key fix (4.4, 4.9)', async () => {
    const check = byId('registry.key');
    const publicOnly = { ...fakePrivateJwk(2) } as Record<string, unknown>;
    delete publicOnly.d;
    const bad = [
      '',
      'not json',
      JSON.stringify(publicOnly),
      JSON.stringify({ ...fakePrivateJwk(2), crv: 'P-384' }),
    ];
    for (const value of bad) {
      const r = await check.run(withEnv({ ...goodEnv(), REGISTRY_KEY: value }).ctx);
      expect(r.status, value).toBe('fail');
      expect(r.fix).toBe(KEY_FIX);
      expect(r.detail).not.toContain(value === '' ? '\u0000' : value);
    }
  });

  it('key: OK prints only the format name (4.4)', async () => {
    const r = await byId('registry.key').run(withEnv(goodEnv()).ctx);
    expect(r.detail).toBe('format ok: P-256 private JWK');
  });

  it('key: unreadable file blocks with the file-first fix', async () => {
    const r = await byId('registry.key').run(makeCtx().ctx);
    expect(r.status).toBe('fail');
    expect(r.fix).toBe('Fix the settings file that is reported above first.');
  });

  it('github id and secret: missing or wrong format fail, names are in the fix', async () => {
    const id = byId('registry.github-id');
    const secret = byId('registry.github-secret');
    for (const v of ['', 'short']) {
      const r = await id.run(withEnv({ ...goodEnv(), GITHUB_CLIENT_ID: v }).ctx);
      expect(r.status).toBe('fail');
      expect(r.fix).toContain('GITHUB_CLIENT_ID');
    }
    for (const v of ['', 'xyz', fakeGithubSecret(3).toUpperCase()]) {
      const r = await secret.run(withEnv({ ...goodEnv(), GITHUB_CLIENT_SECRET: v }).ctx);
      expect(r.status).toBe('fail');
      expect(r.fix).toContain('GITHUB_CLIENT_SECRET');
      expect(r.detail).not.toContain(v === '' ? '\u0000' : v);
    }
    const ok = await secret.run(withEnv(goodEnv()).ctx);
    expect(ok.detail).toBe('ok, 40 characters');
  });

  it('base-url: path, trailing slash or bad scheme fail (4.7)', async () => {
    const check = byId('registry.base-url');
    for (const v of ['http://localhost:8787/', 'http://localhost:8787/x', 'ftp://h', '']) {
      const r = await check.run(withEnv({ ...goodEnv(), PUBLIC_BASE_URL: v }).ctx);
      expect(r.status, v).toBe('fail');
      expect(r.fix).toContain('PUBLIC_BASE_URL');
    }
  });

  it('origins: must list the Wallet origin (4.8)', async () => {
    const check = byId('registry.origins');
    const ok = await check.run(
      withEnv({ ...goodEnv(), REGISTRY_ALLOWED_ORIGINS: 'http://a.test, http://localhost:5173' }).ctx,
    );
    expect(ok.status).toBe('ok');
    const r = await check.run(withEnv({ ...goodEnv(), REGISTRY_ALLOWED_ORIGINS: 'http://a.test' }).ctx);
    expect(r.status).toBe('fail');
    expect(r.fix).toContain('REGISTRY_ALLOWED_ORIGINS');
  });
});
