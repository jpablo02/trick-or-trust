// Feature: seal-signer-callback, Property 5: A Signer that signs with the wrong key is rejected
// **Validates: Requirements 4.7, 4.8, 4.9, 4.11, 6.8**
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
// pool-based keys; see initKeyPool
import { issueBinding } from './binding.js';
import { signChallenge } from './challenge.js';
import { jwkToDid } from './did.js';
import { issueMandate } from './mandate.js';
import { issuePersonCredential } from './person.js';
import { createPresentation } from './presentation.js';
import { signProofJwt } from './proof.js';
import { issueCredential } from './sdjwt.js';
import { initKeyPool, keyPool, type KeyPair } from './testing/arbitraries.js';
import { RUNS } from './testing/config.js';
import { faultySigner, signerFromPrivateJwk } from './testing/signers.js';
import { MANDATE_VCT } from './mandate.js';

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

async function run(fn: Fn, claimed: KeyPair, other: KeyPair, issuer: KeyPair, extra: string) {
  const signer = faultySigner(signerFromPrivateJwk(claimed), { kind: 'wrong-key', key: other });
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

describe('Feature: seal-signer-callback, Property 5: A Signer that signs with the wrong key is rejected', () => {
  it.each(FNS)('%s returns exactly invalid_signature for a wrong-key Signer', async (fn) => {
    await fc.assert(
      fc.asyncProperty(
        fc.nat(1000),
        fc.integer({ min: 1, max: 1000 }),
        fc.nat(1000),
        fc.string({ minLength: 1, maxLength: 20 }),
        async (a, offset, c, extra) => {
          const pool = keyPool();
          const claimed = pool[a % pool.length] as KeyPair;
          const other = pool[(a + 1 + (offset % (pool.length - 1))) % pool.length] as KeyPair;
          const issuer = pool[c % pool.length] as KeyPair;
          expect(other.publicJwk.x).not.toBe(claimed.publicJwk.x);

          const { result, signer } = await run(fn, claimed, other, issuer, extra);
          expect(result).toStrictEqual({ ok: false, reason: 'invalid_signature' });
          expect(Object.keys(result as object).sort()).toEqual(['ok', 'reason']);
          expect(signer.calls.length).toBeLessThanOrEqual(1);
        },
      ),
      { numRuns: RUNS },
    );
  });
});
