// Feature: seal-signer-callback, Property 7: A throwing or rejecting Signer fails closed
// **Validates: Requirements 4.1, 4.2, 4.9, 4.11, 6.8, 9.5**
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
import { faultySigner, signerFromPrivateJwk } from './testing/signers.js';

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

/** Thrown or rejected values: undefined, null, primitives, Error instances, objects. */
const thrownValue = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.boolean(),
  fc.integer(),
  fc.double(),
  fc.bigInt(),
  fc.string(),
  fc.string().map((m) => new Error(m)),
  fc.string().map((m) => new TypeError(m)),
  fc.record({ message: fc.string(), code: fc.integer() }),
  fc.array(fc.anything(), { maxLength: 3 }),
  fc.anything(),
);

async function run(fn: Fn, kind: 'throw-sync' | 'reject', value: unknown, claimed: KeyPair, issuer: KeyPair, extra: string) {
  const signer = faultySigner(signerFromPrivateJwk(claimed), { kind, value });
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

describe('Feature: seal-signer-callback, Property 7: A throwing or rejecting Signer fails closed', () => {
  for (const kind of ['throw-sync', 'reject'] as const) {
    it.each(FNS)(`%s returns exactly invalid_signature when sign ${kind === 'reject' ? 'rejects' : 'throws'}`, async (fn) => {
      await fc.assert(
        fc.asyncProperty(
          fc.nat(1000),
          fc.nat(1000),
          fc.string({ minLength: 1, maxLength: 20 }),
          thrownValue,
          async (a, c, extra, value) => {
            const pool = keyPool();
            const claimed = pool[a % pool.length] as KeyPair;
            const issuer = pool[c % pool.length] as KeyPair;

            // A propagated throw would reject here and fail the property.
            const { result, signer } = await run(fn, kind, value, claimed, issuer, extra);
            expect(result).toStrictEqual({ ok: false, reason: 'invalid_signature' });
            expect(Object.keys(result as object).sort()).toEqual(['ok', 'reason']);
            expect(signer.calls.length).toBe(1);
          },
        ),
        { numRuns: RUNS },
      );
    });
  }
});
