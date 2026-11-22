import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { didToJwk } from '@trick-or-trust/seal';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const SCRIPT = fileURLToPath(new URL('../../../scripts/gen-registry-key.mjs', import.meta.url));

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'ttt-genkey-'));
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

function run(): { stdout: string; stderr: string; status: number | null } {
  const r = spawnSync(process.execPath, [SCRIPT], { cwd, encoding: 'utf8' });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

function parse(stdout: string): { keyJson: string; did: string } {
  const lines = stdout.trimEnd().split('\n');
  expect(lines).toHaveLength(2);
  const keyLine = /^REGISTRY_KEY='(.*)'$/.exec(lines[0] as string);
  const didLine = /^VITE_REGISTRY_DID=(did:jwk:[A-Za-z0-9_-]+)$/.exec(lines[1] as string);
  expect(keyLine).not.toBeNull();
  expect(didLine).not.toBeNull();
  return { keyJson: (keyLine as RegExpExecArray)[1] as string, did: (didLine as RegExpExecArray)[1] as string };
}

describe('scripts/gen-registry-key.mjs', () => {
  it('prints a P-256 private JWK and the matching did:jwk, and writes no file', () => {
    const { stdout, status } = run();
    expect(status).toBe(0);
    const { keyJson, did } = parse(stdout);
    const jwk = JSON.parse(keyJson) as Record<string, string>;
    expect(Object.keys(jwk).sort()).toEqual(['crv', 'd', 'kty', 'x', 'y']);
    expect(jwk['kty']).toBe('EC');
    expect(jwk['crv']).toBe('P-256');
    const decoded = didToJwk(did);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) expect(decoded.value).toEqual({ kty: 'EC', crv: 'P-256', x: jwk['x'], y: jwk['y'] });
    expect(did).not.toContain(jwk['d'] as string);
    expect(readdirSync(cwd)).toEqual([]);
  });

  it('prints a key the Registry accepts, with the same DID the Wallet will pin', () => {
    const { keyJson, did } = parse(run().stdout);
    const loaded = loadConfig({
      REGISTRY_KEY: keyJson,
      GITHUB_CLIENT_ID: 'id',
      GITHUB_CLIENT_SECRET: 'secret',
      PUBLIC_BASE_URL: 'http://localhost:8787',
    });
    expect(loaded.ok).toBe(true);
    if (loaded.ok) expect(loaded.value.registryDid).toBe(did);
  });

  it('prints lines that Node reads back unchanged with --env-file', () => {
    const { stdout } = run();
    const { keyJson, did } = parse(stdout);
    const envFile = join(cwd, 'probe.env');
    writeFileSync(envFile, stdout);
    const r = spawnSync(
      process.execPath,
      [
        `--env-file=${envFile}`,
        '-e',
        'process.stdout.write(JSON.stringify([process.env.REGISTRY_KEY, process.env.VITE_REGISTRY_DID]))',
      ],
      { cwd, encoding: 'utf8' },
    );
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual([keyJson, did]);
  });

  it('generates a different key on every run', () => {
    expect(parse(run().stdout).did).not.toBe(parse(run().stdout).did);
  });

  it('keeps the private key out of stderr', () => {
    const { stdout, stderr } = run();
    const jwk = JSON.parse(parse(stdout).keyJson) as Record<string, string>;
    expect(stderr).not.toContain(jwk['d'] as string);
  });
});
