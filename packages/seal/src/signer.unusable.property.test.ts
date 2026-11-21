import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { issueBinding } from './binding.js';
import { jwkToDid } from './did.js';
import { signChallenge } from './challenge.js';
import { issueMandate } from './mandate.js';
import { issuePersonCredential } from './person.js';
import { createPresentation } from './presentation.js';
import { signProofJwt } from './proof.js';
import { arbGarbage, arbKeyPair, initKeyPool, keyPool } from './testing/arbitraries.js';
import type { KeyPair } from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';
import type { FailureReason } from './types.js';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const ctx = { clock: () => NOW };

interface Target {
  readonly name: string;
  readonly reason: FailureReason;
  readonly call: (key: unknown, pair: KeyPair, other: KeyPair) => Promise<unknown>;
}

function didOf(pair: KeyPair): string {
  const did = jwkToDid(pair.publicJwk);
  if (!did.ok) throw new Error('did');
  return did.value;
}

const challenge = { nonce: 'n-1', audience: 'clinic', purpose: 'login', expiresAt: NOW + HOUR };
const limits = {
  action: 'book',
  counterparty: 'clinic',
  maxDurationMinutes: 60,
  notBefore: NOW,
  notAfter: NOW + 24 * HOUR,
};

// Every argument other than the key is valid, so the key is the only possible cause of failure.
const TARGETS: readonly Target[] = [
  {
    name: 'issueBinding',
    reason: 'invalid_did',
    call: (key, _p, other) =>
      issueBinding({ ownerKey: key as never, agentDid: didOf(other), expiresAt: NOW + HOUR }, ctx),
  },
  {
    name: 'issueMandate',
    reason: 'invalid_input',
    call: (key, _p, other) =>
      issueMandate({ ownerKey: key as never, agentDid: didOf(other), limits, expiresAt: NOW + HOUR }, ctx),
  },
  {
    name: 'issuePersonCredential',
    reason: 'invalid_input',
    call: (key, pair) =>
      issuePersonCredential(
        { registryKey: key as never, ownerDid: didOf(pair), claims: { name: 'Ada' }, expiresAt: NOW + HOUR },
        ctx,
      ),
  },
  {
    name: 'signChallenge',
    reason: 'invalid_jwk',
    call: (key) => signChallenge({ ownerKey: key as never, challenge }),
  },
  {
    name: 'createPresentation',
    reason: 'invalid_input',
    call: (key) =>
      createPresentation(
        { holderKey: key as never, credential: 'a.b.c~', claims: [], nonce: 'n-1', audience: 'clinic' },
        ctx,
      ),
  },
  {
    name: 'signProofJwt',
    reason: 'invalid_jwk',
    call: (key) => signProofJwt({ signer: key as never, audience: 'issuer', nonce: 'n-1' }, ctx),
  },
];

type KeyCase = 'garbage' | 'bad-public-jwk' | 'd-and-sign';

/** Public JWKs that `isPublicJwk` rejects, derived from a real one. */
function brokenPublicJwk(pair: KeyPair, variant: number, junk: unknown): unknown {
  const { x, y } = pair.publicJwk;
  switch (variant % 8) {
    case 0: return junk;
    case 1: return { kty: 'RSA', crv: 'P-256', x, y };
    case 2: return { kty: 'EC', crv: 'P-384', x, y };
    case 3: return { kty: 'EC', crv: 'P-256', x };
    case 4: return { kty: 'EC', crv: 'P-256', x: 42, y };
    case 5: return { kty: 'EC', crv: 'P-256', x: x.slice(1), y };
    case 6: return { kty: 'EC', crv: 'P-256', x, y, d: 'AAAA' };
    default: return undefined;
  }
}

function buildKey(kind: KeyCase, pair: KeyPair, variant: number, junk: unknown, sign: (...a: unknown[]) => Promise<string>): unknown {
  switch (kind) {
    case 'garbage':
      return junk;
    case 'bad-public-jwk':
      return { publicJwk: brokenPublicJwk(pair, variant, junk), sign };
    case 'd-and-sign':
      return { publicJwk: pair.publicJwk, d: pair.privateJwk.d, sign };
  }
}

describe('unusable Signer properties', () => {
  beforeAll(async () => {
    await initKeyPool();
    expect(keyPool().length).toBeGreaterThanOrEqual(2);
  });

  // Feature: seal-signer-callback, Property 3: Unusable Signers fail with the PrivateJwk reason and never sign
  // **Validates: Requirements 2.8, 2.9, 7.6**
  for (const target of TARGETS) {
    it(`Property 3: ${target.name} returns ${target.reason} for an unusable key and never signs`, async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom<KeyCase>('garbage', 'bad-public-jwk', 'd-and-sign'),
          arbKeyPair,
          arbKeyPair,
          fc.nat(7),
          // Values over 64 KiB are rejected by the size guard (`invalid_input`) before any key check; that rule is not under test here.
          arbGarbage.filter((g) => typeof g !== 'string' || g.length < 1000),
          async (kind, pair, other, variant, junk) => {
            const calls: unknown[][] = [];
            const sign = (...args: unknown[]): Promise<string> => {
              calls.push(args);
              return Promise.resolve('AAAA');
            };
            const key = buildKey(kind, pair, variant, junk, sign);
            let result: unknown;
            try {
              result = await target.call(key, pair, other);
            } catch (error) {
              throw new Error(`${target.name} threw: ${String(error)}`);
            }
            expect(result).toEqual({ ok: false, reason: target.reason });
            expect(calls).toHaveLength(0);
          },
        ),
        { numRuns: RUNS },
      );
    });
  }
});
