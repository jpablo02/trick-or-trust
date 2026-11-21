import { exportJWK, generateKeyPair } from 'jose';
import { jwkToDid } from '@trick-or-trust/seal';
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

// Feature: registry, Property 1: Configuration failures name only the variable
// **Validates: Requirements 1.1, 1.2, 1.3**

const REQUIRED = ['REGISTRY_KEY', 'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'PUBLIC_BASE_URL'] as const;

let privateKeys: Array<Record<string, string>> = [];

beforeAll(async () => {
  for (let i = 0; i < 3; i++) {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true });
    const jwk = await exportJWK(privateKey);
    privateKeys.push({ kty: jwk.kty!, crv: jwk.crv!, x: jwk.x!, y: jwk.y!, d: jwk.d! });
  }
});

// Distinctive secret-looking values that cannot collide with variable names.
const hex = (minLength: number, maxLength: number) =>
  fc.string({ unit: fc.constantFrom(...'0123456789abcdef'.split('')), minLength, maxLength });
const secret = hex(12, 24).map((h) => `s3cr3t${h}`);

const validEnv = fc
  .record({
    keyIndex: fc.nat(2),
    id: secret,
    clientSecret: secret,
    host: hex(4, 12),
    https: fc.boolean(),
    slash: fc.boolean(),
  })
  .map((r) => {
    const base = `${r.https ? 'https' : 'http'}://h${r.host}.example${r.slash ? '/' : ''}`;
    const key = privateKeys[r.keyIndex]!;
    return {
      key,
      env: {
        REGISTRY_KEY: JSON.stringify(key),
        GITHUB_CLIENT_ID: r.id,
        GITHUB_CLIENT_SECRET: r.clientSecret,
        PUBLIC_BASE_URL: base,
      } as Record<string, string | undefined>,
    };
  });

type Defect = 'missing' | 'empty' | 'notJson' | 'notObject' | 'noD' | 'badCurve';

const defectArb = fc.constantFrom<Defect>('missing', 'empty', 'notJson', 'notObject', 'noD', 'badCurve');

describe('Property 1: Configuration failures name only the variable', () => {
  it('valid env succeeds and registryDid is the did:jwk of the public part', () => {
    fc.assert(
      fc.property(validEnv, ({ key, env }) => {
        const result = loadConfig(env);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const { d: _d, ...pub } = key;
        const did = jwkToDid(pub);
        expect(did.ok).toBe(true);
        if (did.ok) expect(result.value.registryDid).toBe(did.value);
        expect(result.value.baseUrl.endsWith('/')).toBe(false);
      }),
      { numRuns: 100 },
    );
  });

  it('a missing required variable fails naming only that variable', () => {
    fc.assert(
      fc.property(
        validEnv,
        fc.constantFrom(...REQUIRED),
        fc.constantFrom<'missing' | 'empty'>('missing', 'empty'),
        ({ env }, name, how) => {
          const broken = { ...env };
          if (how === 'missing') delete broken[name];
          else broken[name] = '   ';
          const result = loadConfig(broken);
          expect(result.ok).toBe(false);
          if (result.ok) return;
          expect(result.error.variable).toBe(name);
          const serialized = JSON.stringify(result);
          for (const [k, v] of Object.entries(broken)) {
            if (k !== name && v) expect(serialized).not.toContain(v);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('an invalid REGISTRY_KEY fails naming only REGISTRY_KEY and leaks no value', () => {
    fc.assert(
      fc.property(validEnv, defectArb, secret, ({ key, env }, defect, marker) => {
        const broken = { ...env };
        const { d: _d, ...pub } = key;
        switch (defect) {
          case 'missing':
            delete broken['REGISTRY_KEY'];
            break;
          case 'empty':
            broken['REGISTRY_KEY'] = '';
            break;
          case 'notJson':
            broken['REGISTRY_KEY'] = `not-json-${marker}`;
            break;
          case 'notObject':
            broken['REGISTRY_KEY'] = JSON.stringify([marker]);
            break;
          case 'noD':
            broken['REGISTRY_KEY'] = JSON.stringify({ ...pub, extra: marker });
            break;
          case 'badCurve':
            broken['REGISTRY_KEY'] = JSON.stringify({ ...key, crv: marker });
            break;
        }
        const result = loadConfig(broken);
        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.error.variable).toBe('REGISTRY_KEY');
        const serialized = JSON.stringify(result);
        for (const v of Object.values(broken)) {
          if (v) expect(serialized).not.toContain(v);
        }
        expect(serialized).not.toContain(marker);
        expect(serialized).not.toContain(key['d']!);
        expect(serialized).not.toContain(key['x']!);
      }),
      { numRuns: 100 },
    );
  });
});
