import { describe, expect, it } from 'vitest';
import { loadPayConfig } from './config.js';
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
