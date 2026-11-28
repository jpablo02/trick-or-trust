import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

// Finding 2 (live-run-findings). Property 17: the example file sets the data directory.
// **Validates: Requirements 2.2**

const EXAMPLE = fileURLToPath(new URL('../.env.example', import.meta.url));

/** Uncommented KEY=VALUE lines only. Surrounding single quotes are stripped. */
function parseExample(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim());
    if (m === null) continue;
    let value = m[2] as string;
    if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    out[m[1] as string] = value;
  }
  return out;
}

let registryKey = '';

beforeAll(async () => {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  registryKey = JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d });
});

describe('apps/registry/.env.example', () => {
  it('yields a configuration with a data directory once the secret placeholders are filled', () => {
    const env = parseExample(readFileSync(EXAMPLE, 'utf8'));
    env['REGISTRY_KEY'] = registryKey;
    env['GITHUB_CLIENT_ID'] = 'example-client-id';
    env['GITHUB_CLIENT_SECRET'] = 'example-client-secret';
    const result = loadConfig(env);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.dataDir).toBe('./data');
  });
});

// Finding 2 preservation. Property 17: every other variable of the example file is unchanged.
// **Validates: Requirements 3.2**
describe('apps/registry/.env.example preservation', () => {
  const parsed = () => parseExample(readFileSync(EXAMPLE, 'utf8'));

  it('keeps the other uncommented variables and leaves secrets as empty placeholders', () => {
    const env = parsed();
    expect(env['PUBLIC_BASE_URL']).toBe('http://localhost:8787');
    expect(env['PORT']).toBe('8787');
    expect(env['REGISTRY_ALLOWED_ORIGINS']).toBe('http://localhost:5173');
    for (const secret of ['REGISTRY_KEY', 'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET']) {
      expect(env[secret]).toBe('');
    }
    // The optional limits stay commented out.
    for (const name of ['NONCE_RATE_LIMIT', 'NONCE_MAX_ENTRIES', 'STORE_MAX_ENTRIES']) {
      expect(env[name]).toBeUndefined();
    }
  });

  it('loads to the same values for the other variables', () => {
    const env = parsed();
    env['REGISTRY_KEY'] = registryKey;
    env['GITHUB_CLIENT_ID'] = 'example-client-id';
    env['GITHUB_CLIENT_SECRET'] = 'example-client-secret';
    const result = loadConfig(env);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.baseUrl).toBe('http://localhost:8787');
    expect(result.value.port).toBe(8787);
    expect(result.value.allowedOrigins).toEqual(['http://localhost:5173']);
    expect(result.value.secureCookies).toBe(false);
  });

  it('loadConfig without REGISTRY_DATA_DIR still yields no data directory; with it, the value', () => {
    const env = parsed();
    delete env['REGISTRY_DATA_DIR'];
    env['REGISTRY_KEY'] = registryKey;
    env['GITHUB_CLIENT_ID'] = 'example-client-id';
    env['GITHUB_CLIENT_SECRET'] = 'example-client-secret';
    const without = loadConfig(env);
    expect(without.ok).toBe(true);
    if (without.ok) expect('dataDir' in without.value).toBe(false);
    const withDir = loadConfig({ ...env, REGISTRY_DATA_DIR: './somewhere' });
    expect(withDir.ok).toBe(true);
    if (withDir.ok) expect(withDir.value.dataDir).toBe('./somewhere');
  });
});
