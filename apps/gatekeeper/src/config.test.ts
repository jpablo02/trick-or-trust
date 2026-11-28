import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isAllowedPaymentOption, loadConfig, resolveRevocationsUrl } from './config.js';
import { ALLOWED_ASSET, ALLOWED_NETWORK, ALLOWED_SCHEME } from './constants.js';

const GOOD = {
  GATEKEEPER_PUBLIC_ORIGIN: 'https://library.example',
  GATEKEEPER_PAY_TO: '0x1111111111111111111111111111111111111111',
  GATEKEEPER_REGISTRY_DID: 'did:jwk:eyJrdHkiOiJFQyJ9',
  GATEKEEPER_REVOCATIONS_URL: 'https://registry.example/v1/revocations',
};

const fails = (env: Record<string, string | undefined>, variable: string): void => {
  const r = loadConfig(env);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toEqual({ variable });
};

describe('gatekeeper config (Requirements 1.2 to 1.7)', () => {
  it('accepts a minimal environment and applies defaults', () => {
    const r = loadConfig(GOOD);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.origin).toBe('https://library.example');
    expect(r.value.facilitatorUrl).toBe('https://x402.org/facilitator');
    expect(r.value.network).toBe('eip155:84532');
    expect(r.value.asset).toBe('0x036CbD53842c5426634e7929541eC2318f3dCF7e');
    expect(r.value.scheme).toBe('exact');
  });

  it.each(Object.keys(GOOD))('names %s when it is missing', (name) => {
    const env: Record<string, string | undefined> = { ...GOOD };
    delete env[name];
    fails(env, name);
  });

  it('accepts http only for localhost and 127.0.0.1', () => {
    expect(loadConfig({ ...GOOD, GATEKEEPER_PUBLIC_ORIGIN: 'http://localhost:8790' }).ok).toBe(true);
    expect(loadConfig({ ...GOOD, GATEKEEPER_PUBLIC_ORIGIN: 'http://127.0.0.1:8790' }).ok).toBe(true);
    fails({ ...GOOD, GATEKEEPER_PUBLIC_ORIGIN: 'http://library.example' }, 'GATEKEEPER_PUBLIC_ORIGIN');
  });

  it('rejects an origin that is not canonical or is longer than 80 characters', () => {
    for (const o of ['https://Library.example', 'https://library.example/', 'https://library.example:443', 'ftp://x.example']) {
      fails({ ...GOOD, GATEKEEPER_PUBLIC_ORIGIN: o }, 'GATEKEEPER_PUBLIC_ORIGIN');
    }
    const longHost = `https://${'a'.repeat(63)}.${'b'.repeat(10)}.example`;
    expect(longHost.length).toBeGreaterThan(80);
    fails({ ...GOOD, GATEKEEPER_PUBLIC_ORIGIN: longHost }, 'GATEKEEPER_PUBLIC_ORIGIN');
  });

  it('rejects bad address, DID, URLs and numbers by name', () => {
    fails({ ...GOOD, GATEKEEPER_PAY_TO: '0x123' }, 'GATEKEEPER_PAY_TO');
    fails({ ...GOOD, GATEKEEPER_REGISTRY_DID: 'did:web:x.example' }, 'GATEKEEPER_REGISTRY_DID');
    fails({ ...GOOD, GATEKEEPER_REVOCATIONS_URL: 'http://registry.example/x' }, 'GATEKEEPER_REVOCATIONS_URL');
    fails({ ...GOOD, GATEKEEPER_FACILITATOR_URL: 'http://evil.example' }, 'GATEKEEPER_FACILITATOR_URL');
    fails({ ...GOOD, GATEKEEPER_PORT: '0' }, 'GATEKEEPER_PORT');
    fails({ ...GOOD, GATEKEEPER_NONCE_SECONDS: '1' }, 'GATEKEEPER_NONCE_SECONDS');
    fails({ ...GOOD, GATEKEEPER_LOG_SIZE: 'x' }, 'GATEKEEPER_LOG_SIZE');
  });

  it('nonce lifetime defaults to 180 and accepts only 30..300 (Requirement 4.3)', () => {
    const secs = (v: string | undefined) => {
      const r = loadConfig({ ...GOOD, GATEKEEPER_NONCE_SECONDS: v });
      return r.ok ? r.value.nonceSeconds : undefined;
    };
    expect(secs(undefined)).toBe(180);
    expect(secs('30')).toBe(30);
    expect(secs('300')).toBe(300);
    expect(secs('29')).toBeUndefined();
    expect(secs('301')).toBeUndefined();
  });

  it('log size defaults to 50 and accepts only 1..500 (Requirement 10.2)', () => {
    const size = (v: string | undefined) => {
      const r = loadConfig({ ...GOOD, GATEKEEPER_LOG_SIZE: v });
      return r.ok ? r.value.logSize : undefined;
    };
    expect(size(undefined)).toBe(50);
    expect(size('1')).toBe(1);
    expect(size('500')).toBe(500);
    expect(size('0')).toBeUndefined();
    expect(size('501')).toBeUndefined();
  });

  it('reports only the variable name, never the value', () => {
    const r = loadConfig({ ...GOOD, GATEKEEPER_PAY_TO: 'secret-looking-value' });
    expect(r).toEqual({ ok: false, error: { variable: 'GATEKEEPER_PAY_TO' } });
  });
});

describe('payment allow-list (Requirement 1.5)', () => {
  it('accepts only the exact network, asset and scheme', () => {
    expect(isAllowedPaymentOption({ network: ALLOWED_NETWORK, asset: ALLOWED_ASSET, scheme: ALLOWED_SCHEME })).toBe(true);
  });

  it('rejects any other combination', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), fc.string(), (network, asset, scheme) => {
        fc.pre(network !== ALLOWED_NETWORK || asset !== ALLOWED_ASSET || scheme !== ALLOWED_SCHEME);
        expect(isAllowedPaymentOption({ network, asset, scheme })).toBe(false);
      }),
      { numRuns: 100 },
    );
    expect(isAllowedPaymentOption({ network: ALLOWED_NETWORK, asset: ALLOWED_ASSET.toLowerCase(), scheme: ALLOWED_SCHEME })).toBe(false);
    expect(isAllowedPaymentOption({ network: 'eip155:8453', asset: ALLOWED_ASSET, scheme: ALLOWED_SCHEME })).toBe(false);
  });
});

describe('resolveRevocationsUrl (finding 4)', () => {
  it.each([
    ['https://registry.example', 'https://registry.example/v1/revocations'],
    ['https://registry.example/', 'https://registry.example/v1/revocations'],
    ['https://registry.example/v1/revocations', 'https://registry.example/v1/revocations'],
    ['https://registry.example/v1/revocations/', 'https://registry.example/v1/revocations'],
    ['https://registry.example/registry', 'https://registry.example/registry/v1/revocations'],
    ['http://localhost:8787', 'http://localhost:8787/v1/revocations'],
  ])('resolves %s', (raw, expected) => {
    expect(resolveRevocationsUrl(raw)).toBe(expected);
  });

  it.each([
    'http://registry.example',
    'https://user:pw@registry.example',
    'https://registry.example/#x',
    'ftp://registry.example',
    'not a url',
    '',
  ])('rejects %s', (raw) => {
    expect(resolveRevocationsUrl(raw)).toBeUndefined();
  });
});
