import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { didToJwk, isPublicJwk, jwkToDid } from '../did.js';
import { authorize } from '../limits.js';
import { isRevoked } from '../revocation.js';
import {
  arbActionRequest,
  arbClaims,
  arbGarbage,
  arbKeyPair,
  arbLimits,
  arbMalformedDid,
  arbPublicJwk,
  arbRevocationList,
  arbChainSpec,
  initKeyPool,
} from './arbitraries.js';
import { RUNS } from './config.js';
import { FakeClock, SpyNonceStore, ThrowingNonceStore } from './doubles.js';

beforeAll(async () => {
  await initKeyPool();
});

describe('arbitraries', () => {
  it('arbKeyPair yields matching public/private JWKs', () => {
    fc.assert(
      fc.property(arbKeyPair, (k) => {
        expect(isPublicJwk(k.publicJwk)).toBe(true);
        expect(k.privateJwk.x).toBe(k.publicJwk.x);
        expect(jwkToDid(k.publicJwk).ok).toBe(true);
      }),
      { numRuns: RUNS },
    );
  });

  it('arbPublicJwk and arbMalformedDid are accepted and rejected by the did module', () => {
    fc.assert(
      fc.property(arbPublicJwk, arbMalformedDid, (jwk, bad) => {
        expect(jwkToDid(jwk).ok).toBe(true);
        const res = didToJwk(bad);
        expect(res.ok).toBe(false);
      }),
      { numRuns: RUNS },
    );
  });

  it('arbLimits, arbActionRequest, arbClaims, arbRevocationList and arbGarbage generate', () => {
    fc.assert(
      fc.property(
        arbLimits.chain((l) => fc.tuple(fc.constant(l), arbActionRequest(l))),
        arbClaims,
        arbRevocationList,
        arbGarbage,
        ([limits, request], claims, list, _garbage) => {
          expect(limits.notAfter).toBeGreaterThan(limits.notBefore);
          expect(typeof claims.name).toBe('string');
          expect(list.ids.every((id) => isRevoked(list, id))).toBe(true);
          expect(['boolean']).toContain(typeof authorize(request, limits).ok);
        },
      ),
      { numRuns: 20 },
    );
  });

  it('arbChainSpec produces in-limits actions', () => {
    fc.assert(
      fc.property(arbChainSpec, (s) => {
        expect(authorize(s.action, s.limits).ok).toBe(true);
        expect(new Set(s.keyIndexes).size).toBe(5);
      }),
      { numRuns: RUNS },
    );
  });
});

describe('doubles', () => {
  it('FakeClock moves only when told to', () => {
    const c = new FakeClock(1000);
    expect(c.clock()).toBe(1000);
    c.advance(500);
    expect(c.clock()).toBe(1500);
    c.set(7);
    expect(c.now()).toBe(7);
  });

  it('SpyNonceStore records calls and delegates', async () => {
    const s = new SpyNonceStore();
    expect(s.untouched).toBe(true);
    expect(await s.consume('n')).toBe('consumed');
    expect(await s.consume('n')).toBe('already_used');
    expect(s.calls).toEqual(['n', 'n']);
    expect(s.consumed).toEqual(['n']);
  });

  it('ThrowingNonceStore always rejects', async () => {
    const s = new ThrowingNonceStore();
    await expect(s.consume('n')).rejects.toThrow();
    expect(s.calls).toBe(1);
  });
});

describe('run counts', () => {
  // Finding 10: nobody may lower these to hide slow-test flakes; the fix is a timeout.
  it('RUNS is 100 and the two approval test files use 25', () => {
    expect(RUNS).toBe(100);
    for (const name of ['challenge-decline.property.test.ts', 'challenge-approval.preservation.property.test.ts']) {
      const source = readFileSync(new URL('../' + name, import.meta.url), 'utf8');
      expect(source).toMatch(/^const RUNS = 25;$/m);
    }
  });
});
