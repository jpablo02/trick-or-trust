import { describe, expect, it } from 'vitest';
import { loadPayConfig, SHOP_ORIGIN_INVALID } from './config.js';
import { isPayErrorCode, payErrorMessage } from './errors.js';

const DID = 'did:jwk:eyJrdHkiOiJFQyJ9';

describe('gatekeeper settings', () => {
  it('are optional and read from TTT_REVOCATIONS_URL and TTT_REGISTRY_DID', () => {
    const none = loadPayConfig({});
    expect(none.ok && none.value.revocationsUrl).toBeUndefined();
    const set = loadPayConfig({ TTT_REVOCATIONS_URL: 'https://registry.example/', TTT_REGISTRY_DID: DID });
    expect(set.ok && set.value.revocationsUrl).toBe('https://registry.example');
    expect(set.ok && set.value.registryDid).toBe(DID);
    const empty = loadPayConfig({ TTT_REVOCATIONS_URL: '', TTT_REGISTRY_DID: '' });
    expect(empty.ok && empty.value.registryDid).toBeUndefined();
  });

  it('rejects an insecure URL and a malformed DID by variable name only', () => {
    for (const [name, value] of [
      ['TTT_REVOCATIONS_URL', 'http://registry.example'],
      ['TTT_REVOCATIONS_URL', 'https://u:p@registry.example'],
      ['TTT_REVOCATIONS_URL', 'not a url'],
      ['TTT_REGISTRY_DID', 'did:web:example.com'],
    ] as const) {
      const result = loadPayConfig({ [name]: value });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.names).toEqual([name]);
    }
    expect(loadPayConfig({ TTT_REVOCATIONS_URL: 'http://localhost:8788' }).ok).toBe(true);
  });

  it('reads TTT_SHOP_ORIGIN as an optional canonical origin', () => {
    const none = loadPayConfig({});
    expect(none.ok && none.value.shopOrigin).toBeUndefined();
    const empty = loadPayConfig({ TTT_SHOP_ORIGIN: '' });
    expect(empty.ok && empty.value.shopOrigin).toBeUndefined();
    const set = loadPayConfig({ TTT_SHOP_ORIGIN: 'HTTPS://Shop.Example:443/library?x=1' });
    expect(set.ok && set.value.shopOrigin).toBe('https://shop.example');
  });

  it('does not fail the config load on an invalid TTT_SHOP_ORIGIN; shopOrigin is the marker and other fields are unchanged', () => {
    const baseline = loadPayConfig({ TTT_REGISTRY_DID: DID });
    expect(baseline.ok).toBe(true);
    if (!baseline.ok) return;
    const { shopOrigin: _u, ...baselineRest } = baseline.value;
    for (const value of ['not a url', 'ftp://shop.example', 'https://u:p@shop.example', 'https://@shop.example']) {
      const result = loadPayConfig({ TTT_REGISTRY_DID: DID, TTT_SHOP_ORIGIN: value });
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.value.shopOrigin).toBe(SHOP_ORIGIN_INVALID);
      const { shopOrigin: _s, ...rest } = result.value;
      expect(rest).toEqual(baselineRest);
    }
  });

  it('still reports other invalid settings by name when TTT_SHOP_ORIGIN is also invalid', () => {
    const result = loadPayConfig({ TTT_SHOP_ORIGIN: 'not a url', TTT_REGISTRY_DID: 'did:web:example.com' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.names).toEqual(['TTT_REGISTRY_DID']);
  });

  it('has the new error codes with a no-retry message', () => {
    for (const code of [
      'challenge_invalid',
      'challenge_audience',
      'challenge_expired',
      'challenge_too_short',
      'person_missing',
      'person_expired',
      'person_invalid',
      'revocation_unavailable',
      'gatekeeper_requires_mandate',
      'chain_unavailable',
      'gatekeeper_rejected',
    ]) {
      expect(isPayErrorCode(code), code).toBe(true);
      if (isPayErrorCode(code)) expect(payErrorMessage(code)).toContain('Do not retry on your own');
    }
  });
});
