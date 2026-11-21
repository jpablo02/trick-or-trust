import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { issueBinding } from './binding.js';
import { signChallenge } from './challenge.js';
import { jwkToDid } from './did.js';
import { issueMandate } from './mandate.js';
import { issuePersonCredential } from './person.js';
import { createPresentation } from './presentation.js';
import { signProofJwt } from './proof.js';
import {
  arbClaims,
  arbGarbage,
  arbKeyPair,
  arbLimits,
  arbMalformedDid,
  initKeyPool,
  keyPool,
  type KeyPair,
} from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';
import { signerFromPrivateJwk } from './testing/signers.js';
import type { Result, SigningKey } from './types.js';

const NOW = 1_800_000_000_000;
const DAY_MS = 86_400_000;

function didOf(pair: KeyPair): string {
  const did = jwkToDid(pair.publicJwk);
  if (!did.ok) throw new Error('did');
  return did.value;
}

// ---- generators for valid and invalid inputs ----

/** Expiry candidates: before, at, inside and beyond typical windows, plus non-integers and non-finite values. */
const arbExpiry = fc.oneof(
  { weight: 5, arbitrary: fc.integer({ min: 1, max: 40 * DAY_MS }).map((o) => NOW + o) },
  { weight: 2, arbitrary: fc.integer({ min: -DAY_MS, max: 0 }).map((o) => NOW + o) },
  { weight: 1, arbitrary: fc.constantFrom(NaN, Infinity, 1.5, -1, 0, NOW + 0.5) },
  { weight: 1, arbitrary: arbGarbage as fc.Arbitrary<unknown> },
);

const arbDid = (valid: () => string): fc.Arbitrary<string> =>
  fc.oneof({ weight: 4, arbitrary: fc.constant(null).map(valid) }, { weight: 1, arbitrary: arbMalformedDid });

const arbText = fc.oneof(
  { weight: 4, arbitrary: fc.string({ minLength: 1, maxLength: 40 }) as fc.Arbitrary<unknown> },
  { weight: 1, arbitrary: fc.constantFrom('', 'x'.repeat(257), undefined, null, 5) as fc.Arbitrary<unknown> },
);

const arbClock = fc.oneof(
  { weight: 5, arbitrary: fc.constant<unknown>(NOW) },
  { weight: 1, arbitrary: fc.constantFrom<unknown>(NaN, -1, 1.5, Infinity, '1', undefined) },
);

const arbLimitsMaybeBad = fc.oneof(
  { weight: 4, arbitrary: arbLimits as fc.Arbitrary<unknown> },
  { weight: 1, arbitrary: arbLimits.map((l) => ({ ...l, notAfter: l.notBefore })) as fc.Arbitrary<unknown> },
  { weight: 1, arbitrary: arbLimits.map((l) => ({ ...l, maxDurationMinutes: 0 })) as fc.Arbitrary<unknown> },
  { weight: 1, arbitrary: arbLimits.map((l) => ({ ...l, action: '' })) as fc.Arbitrary<unknown> },
  { weight: 1, arbitrary: arbGarbage },
);

const arbClaimsMaybeBad = fc.oneof(
  { weight: 4, arbitrary: arbClaims as fc.Arbitrary<unknown> },
  { weight: 1, arbitrary: fc.constantFrom<unknown>({}, { name: '' }, { name: 5 }, null, [], 'name') },
  { weight: 1, arbitrary: arbGarbage },
);

interface Case {
  readonly label: string;
  /** Runs the signing function with `key` as the signing key. `pair` is the key pair behind `key`. */
  readonly run: (key: SigningKey, pair: KeyPair) => Promise<Result<unknown>>;
}

const ctx = { clock: () => NOW };

const arbCase: fc.Arbitrary<Case> = fc.oneof(
  // issueBinding
  fc.record({ agent: arbKeyPair, did: fc.boolean(), badDid: arbMalformedDid, expiresAt: arbExpiry }).map(
    ({ agent, did, badDid, expiresAt }): Case => ({
      label: 'issueBinding',
      run: (key) =>
        issueBinding(
          { ownerKey: key, agentDid: did ? didOf(agent) : badDid, expiresAt } as never,
          ctx,
        ),
    }),
  ),
  // issueMandate
  fc
    .record({
      agent: arbKeyPair,
      did: fc.boolean(),
      badDid: arbMalformedDid,
      limits: arbLimitsMaybeBad,
      expiry: arbExpiry,
      useWindowEnd: fc.boolean(),
    })
    .map(
      ({ agent, did, badDid, limits, expiry, useWindowEnd }): Case => ({
        label: 'issueMandate',
        run: (key) => {
          const notAfter = (limits as { notAfter?: unknown } | null)?.notAfter;
          const expiresAt =
            useWindowEnd && typeof notAfter === 'number' ? notAfter - (notAfter % 1000) : expiry;
          return issueMandate(
            { ownerKey: key, agentDid: did ? didOf(agent) : badDid, limits, expiresAt } as never,
            { clock: () => Math.min(NOW, typeof notAfter === 'number' ? notAfter - 1 : NOW) },
          );
        },
      }),
    ),
  // issuePersonCredential
  fc
    .record({
      owner: arbKeyPair,
      did: fc.boolean(),
      badDid: arbMalformedDid,
      claims: arbClaimsMaybeBad,
      expiresAt: arbExpiry,
      issuer: fc.oneof(fc.constant<unknown>(undefined), fc.constant<unknown>('https://registry.example'), arbText),
    })
    .map(
      ({ owner, did, badDid, claims, expiresAt, issuer }): Case => ({
        label: 'issuePersonCredential',
        run: (key) =>
          issuePersonCredential(
            {
              registryKey: key,
              ownerDid: did ? didOf(owner) : badDid,
              claims,
              expiresAt,
              ...(issuer === undefined ? {} : { registryIssuer: issuer }),
            } as never,
            ctx,
          ),
      }),
    ),
  // signChallenge
  fc
    .record({
      valid: fc.boolean(),
      nonce: arbText,
      audience: arbText,
      purpose: arbText,
      expiresAt: arbExpiry,
      garbage: arbGarbage,
    })
    .map(
      ({ valid, nonce, audience, purpose, expiresAt, garbage }): Case => ({
        label: 'signChallenge',
        run: (key) =>
          signChallenge({
            ownerKey: key,
            challenge: valid
              ? { nonce: 'n-1', audience: 'clinic', purpose: 'book', expiresAt: NOW + 60_000 }
              : { nonce, audience, purpose, expiresAt },
            ...(valid ? {} : { extra: garbage }),
          } as never),
      }),
    ),
  // createPresentation
  fc
    .record({
      goodCredential: fc.boolean(),
      garbageCredential: arbGarbage,
      claims: fc.oneof(
        fc.constant<unknown>([]),
        fc.constant<unknown>(['name']),
        fc.constant<unknown>(['absent']),
        arbGarbage,
        fc.array(arbText, { maxLength: 3 }),
      ),
      nonce: arbText,
      audience: arbText,
      clock: arbClock,
    })
    .map(
      ({ goodCredential, garbageCredential, claims, nonce, audience, clock }): Case => ({
        label: 'createPresentation',
        run: async (key, pair) => {
          let credential: unknown = garbageCredential;
          if (goodCredential) {
            const owner = keyPool()[0] as KeyPair;
            const issued = await issueBinding(
              { ownerKey: owner.privateJwk, agentDid: didOf(pair), expiresAt: NOW + DAY_MS },
              ctx,
            );
            if (!issued.ok) throw new Error('fixture binding');
            credential = issued.value.credential;
          }
          return createPresentation(
            { holderKey: key, credential, claims, nonce, audience } as never,
            { clock: () => clock as number },
          );
        },
      }),
    ),
  // createPresentation with the happy-path shape, so successes are well represented
  fc
    .record({ nonce: fc.string({ minLength: 1, maxLength: 40 }), audience: fc.string({ minLength: 1, maxLength: 40 }) })
    .map(
      ({ nonce, audience }): Case => ({
        label: 'createPresentation-valid',
        run: async (key, pair) => {
          const owner = keyPool()[0] as KeyPair;
          const issued = await issueBinding(
            { ownerKey: owner.privateJwk, agentDid: didOf(pair), expiresAt: NOW + DAY_MS },
            ctx,
          );
          if (!issued.ok) throw new Error('fixture binding');
          return createPresentation(
            { holderKey: key, credential: issued.value.credential, claims: [], nonce, audience },
            ctx,
          );
        },
      }),
    ),
  // signProofJwt
  fc.record({ audience: arbText, nonce: arbText, clock: arbClock }).map(
    ({ audience, nonce, clock }): Case => ({
      label: 'signProofJwt',
      run: (key) =>
        signProofJwt({ signer: key, audience, nonce } as never, { clock: () => clock as number }),
    }),
  ),
);

describe('signer same-result properties', () => {
  beforeAll(async () => {
    await initKeyPool();
  });

  // Feature: seal-signer-callback, Property 2: Same result as PrivateJwk for any inputs, and no sign call on other failures
  // **Validates: Requirements 2.10, 3.3, 3.4, 8.8**
  it('Property 2: Signer and PrivateJwk give the same ok and reason, and sign is not called on other failures', async () => {
    let successes = 0;
    let failures = 0;
    await fc.assert(
      fc.asyncProperty(arbKeyPair, arbCase, async (pair, testCase) => {
        const signer = signerFromPrivateJwk(pair);
        const viaSigner = await testCase.run(signer, pair);
        const viaJwk = await testCase.run(pair.privateJwk, pair);

        expect(viaSigner.ok, testCase.label).toBe(viaJwk.ok);
        if (viaSigner.ok) {
          successes += 1;
          return;
        }
        failures += 1;
        expect(viaJwk.ok).toBe(false);
        if (!viaJwk.ok) expect(viaSigner.reason, testCase.label).toBe(viaJwk.reason);
        if (viaSigner.reason !== 'invalid_signature') expect(signer.calls).toHaveLength(0);
      }),
      { numRuns: RUNS },
    );
    // Both outcomes must be exercised, otherwise the property is vacuous.
    expect(successes).toBeGreaterThan(0);
    expect(failures).toBeGreaterThan(0);
  });
});
