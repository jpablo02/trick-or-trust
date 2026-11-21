// Feature: seal-signer-callback, Property 4: sign is called once with exactly the signing input
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { issueBinding } from './binding.js';
import { createChallenge, signChallenge } from './challenge.js';
import { jwkToDid } from './did.js';
import { issueMandate } from './mandate.js';
import { issuePersonCredential } from './person.js';
import { createPresentation } from './presentation.js';
import { arbClaims, arbKeyPair, arbLimits, initKeyPool, keyPool } from './testing/arbitraries.js';
import type { KeyPair } from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';
import { signerFromCryptoKey, signerFromPrivateJwk } from './testing/signers.js';
import type { RecordingSigner } from './testing/signers.js';
import type { Result } from './types.js';

/** First two dot-separated segments of a compact JWS. */
const signingInput = (jws: string): string => jws.split('.').slice(0, 2).join('.');

function expectOnce(signer: RecordingSigner, input: string): void {
  expect(signer.calls).toHaveLength(1);
  expect(signer.calls[0]).toHaveLength(1);
  expect(signer.calls[0]?.[0]).toBe(input);
}

function value<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(`unexpected failure: ${result.reason}`);
  return result.value;
}

const didOf = (pair: KeyPair): string => value(jwkToDid(pair.publicJwk));

/** A fresh honest Signer: pool-backed (extractable) or WebCrypto-backed (non-extractable). */
type SignerCase = { kind: 'pool'; pair: KeyPair } | { kind: 'crypto' };
const arbSignerCase: fc.Arbitrary<SignerCase> = fc.oneof(
  { arbitrary: arbKeyPair.map((pair): SignerCase => ({ kind: 'pool', pair })), weight: 4 },
  { arbitrary: fc.constant<SignerCase>({ kind: 'crypto' }), weight: 1 },
);

let cryptoSigner: RecordingSigner;

beforeAll(async () => {
  await initKeyPool();
  cryptoSigner = await signerFromCryptoKey();
});

function makeSigner(c: SignerCase): RecordingSigner {
  if (c.kind === 'pool') return signerFromPrivateJwk(c.pair);
  cryptoSigner.calls.length = 0;
  return cryptoSigner;
}

const arbNow = fc.integer({ min: 1_600_000_000_000, max: 2_000_000_000_000 });
const DAY_MS = 86_400_000;

describe('Property 4: sign is called once with exactly the signing input', () => {
  it('issueBinding: one call, one argument, equal to the issuer JWT', async () => {
    await fc.assert(
      fc.asyncProperty(arbSignerCase, arbKeyPair, arbNow, fc.integer({ min: 1, max: 30 * DAY_MS }), async (c, agent, now, ttl) => {
        const signer = makeSigner(c);
        const out = value(await issueBinding({ ownerKey: signer, agentDid: didOf(agent), expiresAt: now + ttl }, { clock: () => now }));
        expectOnce(signer, signingInput(out.credential.split('~')[0] as string));
      }),
      { numRuns: RUNS },
    );
  });

  it('issueMandate: one call, one argument, equal to the issuer JWT', async () => {
    await fc.assert(
      fc.asyncProperty(arbSignerCase, arbKeyPair, arbLimits, async (c, agent, limits) => {
        const signer = makeSigner(c);
        const out = value(
          await issueMandate(
            { ownerKey: signer, agentDid: didOf(agent), limits, expiresAt: limits.notAfter },
            { clock: () => limits.notBefore },
          ),
        );
        expectOnce(signer, signingInput(out.credential.split('~')[0] as string));
      }),
      { numRuns: RUNS },
    );
  });

  it('issuePersonCredential: one call, one argument, equal to the issuer JWT', async () => {
    await fc.assert(
      fc.asyncProperty(arbSignerCase, arbKeyPair, arbClaims, arbNow, fc.integer({ min: 1, max: 365 * DAY_MS }), async (c, owner, claims, now, ttl) => {
        const signer = makeSigner(c);
        const out = value(
          await issuePersonCredential(
            { registryKey: signer, ownerDid: didOf(owner), claims, expiresAt: now + ttl },
            { clock: () => now },
          ),
        );
        expectOnce(signer, signingInput(out.credential.split('~')[0] as string));
      }),
      { numRuns: RUNS },
    );
  });

  it('createPresentation: one call, one argument, equal to the KB-JWT', async () => {
    await fc.assert(
      fc.asyncProperty(arbSignerCase, arbKeyPair, arbNow, fc.stringMatching(/^[A-Za-z0-9_-]{1,40}$/), fc.string({ minLength: 1, maxLength: 40 }), async (c, owner, now, nonce, audience) => {
        const holder = makeSigner(c);
        // Credential bound to the holder: the issuer is the pool owner, the subject is the holder's key.
        const holderDid = value(jwkToDid(holder.publicJwk));
        const issued = value(
          await issueBinding(
            { ownerKey: owner.privateJwk, agentDid: holderDid, expiresAt: now + DAY_MS },
            { clock: () => now },
          ),
        );
        const out = value(
          await createPresentation(
            { holderKey: holder, credential: issued.credential, claims: [], nonce, audience },
            { clock: () => now },
          ),
        );
        const kb = out.presentation.slice(out.presentation.lastIndexOf('~') + 1);
        expectOnce(holder, signingInput(kb));
      }),
      { numRuns: RUNS },
    );
  });

  it('signChallenge: one call, one argument, equal to the challenge JWS signing input', async () => {
    await fc.assert(
      fc.asyncProperty(
        arbSignerCase,
        fc.string({ minLength: 1, maxLength: 60 }),
        fc.string({ minLength: 1, maxLength: 60 }),
        fc.integer({ min: 1, max: 300 }),
        arbNow,
        async (c, audience, purpose, lifetimeSeconds, now) => {
          const signer = makeSigner(c);
          const challenge = value(createChallenge({ audience, purpose, lifetimeSeconds }, { clock: () => now }));
          const out = value(await signChallenge({ ownerKey: signer, challenge }));
          expectOnce(signer, signingInput(out.jws));
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('keeps the key pool available', () => {
    expect(keyPool().length).toBeGreaterThan(0);
  });
});
