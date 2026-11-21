// Feature: seal-signer-callback, Property 6: Malformed Signer output is rejected
// **Validates: Requirements 4.3, 4.4, 4.5, 4.6, 4.8, 4.9, 4.11, 6.8, 9.4**
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { issueBinding } from './binding.js';
import { signChallenge } from './challenge.js';
import { jwkToDid } from './did.js';
import { issueMandate, MANDATE_VCT } from './mandate.js';
import { issuePersonCredential } from './person.js';
import { createPresentation } from './presentation.js';
import { signProofJwt } from './proof.js';
import { issueCredential } from './sdjwt.js';
import { initKeyPool, keyPool, type KeyPair } from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';
import { faultySigner, signerFromPrivateJwk, type SignerFaultSpec } from './testing/signers.js';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const ctx = { clock: () => NOW };

const FNS = [
  'issuePersonCredential',
  'issueBinding',
  'issueMandate',
  'signChallenge',
  'createPresentation',
  'signProofJwt',
] as const;
type Fn = (typeof FNS)[number];

beforeAll(async () => {
  await initKeyPool();
});

function didOf(pair: KeyPair): string {
  const did = jwkToDid(pair.publicJwk);
  if (!did.ok) throw new Error('did');
  return did.value;
}

/** Every malformed-output class from Requirement 9.4. */
const nonStringValue = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.double({ noNaN: false }),
  fc.integer(),
  fc.boolean(),
  fc.array(fc.integer({ min: 0, max: 255 })),
  fc.uint8Array({ minLength: 0, maxLength: 80 }),
  fc.object(),
  fc.constant({}),
  fc.constant([]),
);

const faultArb: fc.Arbitrary<SignerFaultSpec> = fc.oneof(
  nonStringValue.map((value): SignerFaultSpec => ({ kind: 'non-string', value })),
  fc.constant<SignerFaultSpec>({ kind: 'empty' }),
  fc.constant<SignerFaultSpec>({ kind: 'not-base64url' }),
  fc.constant<SignerFaultSpec>({ kind: 'padded' }),
  fc.oneof(fc.constantFrom(0, 1, 2, 63, 65, 70, 71, 72, 128), fc.integer({ min: 0, max: 300 }))
    .filter((bytes) => bytes !== 64)
    .map((bytes): SignerFaultSpec => ({ kind: 'wrong-length', bytes })),
  fc.constant<SignerFaultSpec>({ kind: 'random-64' }),
  fc.constant<SignerFaultSpec>({ kind: 'signed-other-data' }),
  fc.nat(511).map((bit): SignerFaultSpec => ({ kind: 'bit-flip', bit })),
);

async function run(fn: Fn, claimed: KeyPair, issuer: KeyPair, fault: SignerFaultSpec, extra: string) {
  const signer = faultySigner(signerFromPrivateJwk(claimed), fault);
  const agentDid = didOf(issuer);
  let result: unknown;
  switch (fn) {
    case 'issuePersonCredential':
      result = await issuePersonCredential(
        { registryKey: signer, ownerDid: agentDid, claims: { name: extra }, expiresAt: NOW + DAY },
        ctx,
      );
      break;
    case 'issueBinding':
      result = await issueBinding({ ownerKey: signer, agentDid, expiresAt: NOW + DAY }, ctx);
      break;
    case 'issueMandate':
      result = await issueMandate(
        {
          ownerKey: signer,
          agentDid,
          limits: { action: 'book', counterparty: extra, maxDurationMinutes: 60, notBefore: NOW, notAfter: NOW + 2 * DAY },
          expiresAt: NOW + DAY,
        },
        ctx,
      );
      break;
    case 'signChallenge':
      result = await signChallenge({
        ownerKey: signer,
        challenge: { nonce: 'n-' + extra, audience: 'aud', purpose: 'p', expiresAt: NOW + 60_000 },
      });
      break;
    case 'createPresentation': {
      const issued = await issueCredential({
        issuerKey: issuer.privateJwk,
        vct: MANDATE_VCT,
        iss: agentDid,
        sub: didOf(claimed),
        issuedAt: NOW,
        expiresAt: NOW + DAY,
        cnf: claimed.publicJwk,
        claims: { limits: { action: 'book' } },
      });
      result = await createPresentation(
        { holderKey: signer, credential: issued.credential, claims: [], nonce: 'n-' + extra, audience: 'aud' },
        ctx,
      );
      break;
    }
    case 'signProofJwt':
      result = await signProofJwt({ signer, audience: 'https://issuer.example/' + extra, nonce: 'n-' + extra }, ctx);
      break;
  }
  return { result, signer };
}

describe('Feature: seal-signer-callback, Property 6: Malformed Signer output is rejected', () => {
  it.each(FNS)('%s returns exactly invalid_signature for malformed Signer output', async (fn) => {
    await fc.assert(
      fc.asyncProperty(
        fc.nat(1000),
        fc.nat(1000),
        faultArb,
        fc.string({ minLength: 1, maxLength: 20 }),
        async (a, c, fault, extra) => {
          const pool = keyPool();
          const claimed = pool[a % pool.length] as KeyPair;
          const issuer = pool[c % pool.length] as KeyPair;

          const { result, signer } = await run(fn, claimed, issuer, fault, extra);
          expect(result).toStrictEqual({ ok: false, reason: 'invalid_signature' });
          expect(Object.keys(result as object).sort()).toEqual(['ok', 'reason']);
          expect(signer.calls.length).toBeLessThanOrEqual(1);
        },
      ),
      { numRuns: RUNS },
    );
  });
});
