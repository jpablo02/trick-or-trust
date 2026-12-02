import { describe, expect, it } from 'vitest';
import { jwkToDid, type Did } from '@trick-or-trust/seal';
import { builtInHosts, builtInHostsFor, loadWalletConfig } from './config.js';
import { BASE_SEPOLIA_EXPLORER_ORIGIN } from './hosts.js';

const jwk = { kty: 'EC', crv: 'P-256', x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU', y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0' } as const;

function validDid(): string {
  const r = jwkToDid(jwk);
  if (!r.ok) throw new Error('fixture did');
  return r.value;
}

describe('loadWalletConfig', () => {
  it('accepts a valid https origin and did:jwk', () => {
    const did = validDid();
    const r = loadWalletConfig({ VITE_REGISTRY_ORIGIN: 'https://registry.example.com', VITE_REGISTRY_DID: did });
    expect(r).toEqual({
      ok: true,
      value: { registryOrigin: 'https://registry.example.com', registryDid: did, demoHosts: [] },
    });
  });

  it('reads VITE_DEMO_HOSTS as built-in hosts, skips invalid entries and the Registry itself', () => {
    const did = validDid();
    const r = loadWalletConfig({
      VITE_REGISTRY_ORIGIN: 'https://registry.example.com',
      VITE_REGISTRY_DID: did,
      VITE_DEMO_HOSTS: 'https://relay.example.com, http://evil.example.com, https://registry.example.com/path, https://relay.example.com',
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.demoHosts).toEqual(['https://relay.example.com']);
    expect(builtInHosts(r.value)).toEqual(['https://registry.example.com', 'https://relay.example.com', BASE_SEPOLIA_EXPLORER_ORIGIN]);
  });

  it('lists the Registry and the explorer when the config has no demo host', () => {
    const r = loadWalletConfig({});
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(builtInHosts({ registryOrigin: 'https://x.example', registryDid: validDid() as Did, demoHosts: [] })).toEqual([
      'https://x.example',
      BASE_SEPOLIA_EXPLORER_ORIGIN,
    ]);
  });

  it('builds in the explorer that serves the pocket, and keeps it when the config is invalid', () => {
    expect(BASE_SEPOLIA_EXPLORER_ORIGIN).toBe('https://base-sepolia.blockscout.com');
    const invalid = loadWalletConfig({});
    expect(builtInHostsFor(invalid)).toEqual([BASE_SEPOLIA_EXPLORER_ORIGIN]);
    const valid = loadWalletConfig({ VITE_REGISTRY_ORIGIN: 'https://registry.example.com', VITE_REGISTRY_DID: validDid() });
    expect(builtInHostsFor(valid)).toEqual(['https://registry.example.com', BASE_SEPOLIA_EXPLORER_ORIGIN]);
  });

  it('accepts http on localhost', () => {
    const r = loadWalletConfig({ VITE_REGISTRY_ORIGIN: 'http://localhost:8787', VITE_REGISTRY_DID: validDid() });
    expect(r.ok && r.value.registryOrigin).toBe('http://localhost:8787');
  });

  it('reports a missing origin', () => {
    expect(loadWalletConfig({ VITE_REGISTRY_DID: validDid() })).toEqual({ ok: false, error: 'registry_origin_missing' });
    expect(loadWalletConfig({ VITE_REGISTRY_ORIGIN: '  ', VITE_REGISTRY_DID: validDid() })).toEqual({
      ok: false,
      error: 'registry_origin_missing',
    });
  });

  it.each(['not a url', 'http://registry.example.com', 'ftp://x.example.com', 'https://x.example.com/path', 'https://u:p@x.example.com', 42])(
    'rejects invalid origin %s',
    (origin) => {
      expect(loadWalletConfig({ VITE_REGISTRY_ORIGIN: origin, VITE_REGISTRY_DID: validDid() })).toEqual({
        ok: false,
        error: 'registry_origin_invalid',
      });
    },
  );

  it('reports a missing did', () => {
    expect(loadWalletConfig({ VITE_REGISTRY_ORIGIN: 'https://r.example.com' })).toEqual({ ok: false, error: 'registry_did_missing' });
    expect(loadWalletConfig({ VITE_REGISTRY_ORIGIN: 'https://r.example.com', VITE_REGISTRY_DID: '' })).toEqual({
      ok: false,
      error: 'registry_did_missing',
    });
  });

  it.each(['did:web:example.com', 'did:jwk:not-base64!', 'did:jwk:', 7])('rejects invalid did %s', (did) => {
    expect(loadWalletConfig({ VITE_REGISTRY_ORIGIN: 'https://r.example.com', VITE_REGISTRY_DID: did })).toEqual({
      ok: false,
      error: 'registry_did_invalid',
    });
  });

  it('checks the origin before the did', () => {
    expect(loadWalletConfig({})).toEqual({ ok: false, error: 'registry_origin_missing' });
  });
});
