import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import * as api from './index.js';
import {
  createChallenge,
  createPresentation,
  FAILURE_REASONS,
  issueBinding,
  issueMandate,
  issuePersonCredential,
  jwkToDid,
  signChallenge,
  signProofJwt,
} from './index.js';
import { newCredentialId } from './sdjwt.js';
import { initKeyPool, keyPool } from './testing/arbitraries.js';
import type { KeyPair } from './testing/arbitraries.js';
import { faultySigner, signerFromPrivateJwk } from './testing/signers.js';
import type { Signer } from './types.js';

// API surface and architecture rules for the Signer callback.
// Requirements 1.1-1.4, 1.6, 4.10, 5.4, 5.8, 7.2-7.4, 8.8.

const read = (name: string): string => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');
const strip = (code: string): string =>
  code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');

const NOW = 1_700_000_000_000;
const EXP = NOW + 3_600_000;
const ctx = { clock: () => NOW };

// Every name index.ts exported before this spec (runtime values and types).
const PREVIOUS_VALUES = [
  'FAILURE_REASONS',
  'isPublicJwk',
  'jwkToDid',
  'didToJwk',
  'emptyRevocationList',
  'revoke',
  'isRevoked',
  'serializeRevocationList',
  'parseRevocationList',
  'authorize',
  'InMemoryNonceStore',
  'PERSON_VCT',
  'issuePersonCredential',
  'createPersonPresentation',
  'verifyPersonPresentation',
  'BINDING_VCT',
  'MAX_BINDING_MS',
  'issueBinding',
  'verifyBinding',
  'MANDATE_VCT',
  'issueMandate',
  'verifyMandate',
  'CHALLENGE_JWS_TYP',
  'createChallenge',
  'signChallenge',
  'verifyChallengeResponse',
  'createPresentation',
  'verifyPresentation',
  'verifyChain',
];
const PREVIOUS_TYPES = [
  'Instant', 'Seconds', 'Did', 'PublicJwk', 'PrivateJwk', 'Clock', 'NonceStore', 'RevocationList',
  'SealContext', 'FailureReason', 'Failure', 'Success', 'Result', 'VerificationResult', 'MandateLimits',
  'ActionRequest', 'Challenge', 'ChallengeResponse', 'CredentialKind', 'CredentialClaims', 'BindingClaims',
  'MandateClaims', 'ChainSuccess', 'ChainResult', 'IssuePersonArgs', 'VerifyPersonArgs', 'IssueBindingArgs',
  'VerifyBindingArgs', 'IssueMandateArgs', 'VerifyMandateArgs', 'CreatePresentationArgs',
  'VerifyPresentationArgs', 'VerifyChainArgs',
];

const EXPECTED_REASONS = [
  'invalid_input', 'invalid_did', 'invalid_jwk', 'invalid_expiry', 'invalid_limits', 'invalid_signature',
  'untrusted_issuer', 'expired', 'revoked', 'revocation_unavailable', 'store_unavailable', 'nonce_mismatch',
  'challenge_mismatch', 'nonce_reused', 'key_binding_missing', 'key_binding_mismatch', 'audience_mismatch',
  'claim_not_found', 'chain_broken', 'action_not_allowed', 'counterparty_not_allowed', 'duration_exceeded',
  'outside_date_range', 'invalid_revocation_list', 'invalid_identifier', 'verification_error',
];

/** Names exported by index.ts source, with `type` markers and `as` aliases resolved. */
function indexExportNames(): Set<string> {
  const code = strip(read('index.ts'));
  const names = new Set<string>();
  for (const m of code.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}/g)) {
    for (const part of (m[1] as string).split(',')) {
      const name = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop()?.trim();
      if (name) names.add(name);
    }
  }
  return names;
}

describe('Signer public API surface', () => {
  it('declares Signer only in types.ts (Req 1.1, 1.2, 1.4)', () => {
    const files = ['types.ts', 'signer.ts', 'jws.ts', 'sdjwt.ts', 'binding.ts', 'mandate.ts', 'person.ts',
      'presentation.ts', 'challenge.ts', 'proof.ts', 'index.ts', 'chain.ts', 'guard.ts'];
    const declaring = files.filter((f) =>
      /\b(?:interface|type|class)\s+Signer\b/.test(strip(read(f))),
    );
    expect(declaring).toEqual(['types.ts']);
    expect(strip(read('types.ts'))).toMatch(/type\s+SigningKey\s*=\s*PrivateJwk\s*\|\s*Signer/);
  });

  it('exports every previous name plus Signer, SigningKey and signProofJwt (Req 1.3, 1.6)', () => {
    const names = indexExportNames();
    for (const n of [...PREVIOUS_VALUES, ...PREVIOUS_TYPES]) expect(names.has(n), n).toBe(true);
    for (const n of ['Signer', 'SigningKey', 'signProofJwt']) expect(names.has(n), n).toBe(true);
    // runtime check for values
    for (const n of PREVIOUS_VALUES) expect((api as Record<string, unknown>)[n], n).toBeDefined();
    expect(typeof api.signProofJwt).toBe('function');
  });

  it('does not export the signer module from index.ts (Req 7.2)', () => {
    expect(strip(read('index.ts'))).not.toMatch(/['"]\.\/signer(?:\.js)?['"]/);
    for (const n of ['SignerFault', 'resolveSigningKey', 'publicPartOf', 'signWith', 'wasFaulted',
      'signingFailure', 'isCanonicalEs256Signature']) {
      expect(n in api, n).toBe(false);
      expect(indexExportNames().has(n), n).toBe(false);
    }
  });

  it('keeps the original 26 FAILURE_REASONS first and in order, then the five payment reasons and revocation_rollback (Req 7.3)', () => {
    expect(FAILURE_REASONS.length).toBe(32);
    expect([...FAILURE_REASONS].slice(0, 26)).toEqual(EXPECTED_REASONS);
    expect([...FAILURE_REASONS].slice(26)).toEqual([
      'amount_exceeded',
      'network_not_allowed',
      'asset_not_allowed',
      'payer_not_allowed',
      'daily_limit_exceeded',
      'revocation_rollback',
    ]);
  });

  it('keeps createChallenge and newCredentialId synchronous (Req 7.4)', () => {
    const challenge = createChallenge({ audience: 'a', purpose: 'p', lifetimeSeconds: 60 }, ctx);
    expect(challenge).not.toBeInstanceOf(Promise);
    expect(challenge.ok).toBe(true);
    const id = newCredentialId();
    expect(typeof id).toBe('string');
    expect(id).not.toBeInstanceOf(Promise);
  });
});

describe('Signer behaviour at the API boundary', () => {
  let a: KeyPair;
  let b: KeyPair;

  beforeAll(async () => {
    await initKeyPool();
    a = keyPool()[0] as KeyPair;
    b = keyPool()[1] as KeyPair;
  });

  it('never calls a Signer when the key is a PrivateJwk (Req 4.10, 5.8)', async () => {
    const decoy = faultySigner(signerFromPrivateJwk(a), { kind: 'throw-sync', value: new Error('must not be called') });
    const failing: Signer = {
      publicJwk: { ...decoy.publicJwk },
      sign: () => {
        throw new Error('Signer must not be called with a PrivateJwk');
      },
    };
    // The decoys ride along as unrelated extra fields, never as the signing key.
    const extras = { decoy, failing };
    const agentDid = jwkToDid(b.publicJwk);
    if (!agentDid.ok) throw new Error('did');
    const limits = { action: 'book', counterparty: 'clinic', maxDurationMinutes: 60, notBefore: NOW, notAfter: EXP };

    const results = await Promise.all([
      issueBinding({ ownerKey: a.privateJwk, agentDid: agentDid.value, expiresAt: EXP, ...extras } as never, ctx),
      issueMandate({ ownerKey: a.privateJwk, agentDid: agentDid.value, limits, expiresAt: EXP, ...extras } as never, ctx),
      issuePersonCredential(
        { registryKey: a.privateJwk, subjectDid: agentDid.value, claims: { name: 'Ann' }, expiresAt: EXP, ...extras } as never,
        ctx,
      ),
      signChallenge({ ownerKey: a.privateJwk, challenge: { nonce: 'n', audience: 'a', purpose: 'p', expiresAt: EXP }, ...extras } as never),
      signProofJwt({ signer: a.privateJwk, audience: 'https://issuer.example', nonce: 'n-1', ...extras } as never, ctx),
    ]);
    // Reaching here without a thrown or failed Signer call is the property; check the decoys too.
    expect(decoy.calls).toHaveLength(0);
    expect(results.length).toBe(5);
    expect(results[0]).toMatchObject({ ok: true });
    expect(results[4]).toMatchObject({ ok: true });
  });

  it('leaves the Seal promise pending while a Signer never settles (Req 5.8)', async () => {
    const hanging = faultySigner(signerFromPrivateJwk(a), { kind: 'never-settles' });
    const agentDid = jwkToDid(b.publicJwk);
    if (!agentDid.ok) throw new Error('did');
    const pending = issueBinding({ ownerKey: hanging, agentDid: agentDid.value, expiresAt: EXP }, ctx);
    const TIMEOUT = Symbol('timeout');
    const outcome = await Promise.race([
      pending,
      new Promise<symbol>((resolve) => setTimeout(() => resolve(TIMEOUT), 100)),
    ]);
    expect(outcome).toBe(TIMEOUT);
    expect(hanging.calls).toHaveLength(1);
  });

  it('gives the same invalid_input for oversized claims with a Signer as with a PrivateJwk (Req 5.4, 8.8)', async () => {
    const signer = signerFromPrivateJwk(a);
    const claims = Array.from({ length: 51 }, (_, i) => `claim${i}`);
    const base = { credential: 'x.y.z~', claims, nonce: 'n', audience: 'aud' };
    const withJwk = await createPresentation({ holderKey: a.privateJwk, ...base }, ctx);
    const withSigner = await createPresentation({ holderKey: signer, ...base }, ctx);
    expect(withJwk).toEqual({ ok: false, reason: 'invalid_input' });
    expect(withSigner).toEqual(withJwk);
    expect(signer.calls).toHaveLength(0);

    // Over the 64 KiB input limit: same invalid_input for both key kinds.
    const huge = { credential: 'x.y.z~', claims: ['a'.repeat(70_000)], nonce: 'n', audience: 'aud' };
    const hugeJwk = await createPresentation({ holderKey: a.privateJwk, ...huge }, ctx);
    const hugeSigner = await createPresentation({ holderKey: signer, ...huge }, ctx);
    expect(hugeJwk).toEqual({ ok: false, reason: 'invalid_input' });
    expect(hugeSigner).toEqual(hugeJwk);
    expect(signer.calls).toHaveLength(0);
  });
});
