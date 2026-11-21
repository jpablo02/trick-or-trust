import { exportJWK, generateKeyPair } from 'jose';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { authServerMetadata, issuerMetadata, registryKeyDoc } from './metadata.js';

// Feature: registry, Property 6: Metadata derives from the base URL and never leaks private keys
// **Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.5**

const privateKeys: Array<Record<string, string>> = [];

beforeAll(async () => {
  for (let i = 0; i < 3; i++) {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true });
    const jwk = await exportJWK(privateKey);
    privateKeys.push({ kty: jwk.kty!, crv: jwk.crv!, x: jwk.x!, y: jwk.y!, d: jwk.d! });
  }
});

const label = fc.string({ unit: fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split('')), minLength: 1, maxLength: 12 });

const baseUrlArb = fc
  .record({
    https: fc.boolean(),
    host: label,
    port: fc.option(fc.integer({ min: 1, max: 65535 }), { nil: undefined }),
    path: fc.array(label, { maxLength: 3 }),
    slash: fc.boolean(),
  })
  .map(
    (r) =>
      `${r.https ? 'https' : 'http'}://${r.host}.example${r.port === undefined ? '' : `:${r.port}`}` +
      r.path.map((p) => `/${p}`).join('') +
      (r.slash ? '/' : ''),
  );

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => collectStrings(v, out));
  else if (typeof value === 'object' && value !== null) Object.values(value).forEach((v) => collectStrings(v, out));
  return out;
}

function collectKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => collectKeys(v, out));
  else if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      collectKeys(v, out);
    }
  }
  return out;
}

describe('Property 6: Metadata derives from the base URL and never leaks private keys', () => {
  it('every URL starts with the base URL and no private key material appears', () => {
    fc.assert(
      fc.property(baseUrlArb, fc.nat(2), (rawBase, keyIndex) => {
        const key = privateKeys[keyIndex]!;
        const loaded = loadConfig({
          REGISTRY_KEY: JSON.stringify(key),
          GITHUB_CLIENT_ID: 'id',
          GITHUB_CLIENT_SECRET: 'secret',
          PUBLIC_BASE_URL: rawBase,
        });
        expect(loaded.ok).toBe(true);
        if (!loaded.ok) return;
        const config = loaded.value;
        const base = config.baseUrl;

        const issuer = issuerMetadata(base);
        const auth = authServerMetadata(base);
        const keyDoc = registryKeyDoc(config);

        expect(issuer.credential_issuer).toBe(base);
        expect(issuer.credential_endpoint.startsWith(base)).toBe(true);
        expect(issuer.nonce_endpoint.startsWith(base)).toBe(true);
        expect(auth.issuer).toBe(base);
        expect(auth.token_endpoint.startsWith(base)).toBe(true);

        for (const doc of [issuer, auth]) {
          for (const s of collectStrings(doc)) {
            if (/^https?:\/\//.test(s)) expect(s.startsWith(base)).toBe(true);
          }
        }

        for (const doc of [issuer, auth, keyDoc]) {
          const json = JSON.stringify(doc);
          expect(collectKeys(JSON.parse(json))).not.toContain('d');
          expect(json).not.toContain(key['d']!);
        }
        expect(keyDoc.did).toBe(config.registryDid);
        expect(Object.keys(keyDoc.jwk).sort()).toEqual(['crv', 'kty', 'x', 'y']);
      }),
      { numRuns: 100 },
    );
  });
});
