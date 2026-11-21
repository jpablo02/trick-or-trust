import * as fc from 'fast-check';
import { describe, it } from 'vitest';
import { generateProtectedKey, ownerDidFromJwk } from '../key-protection.js';
import { MemoryKeyStore } from '../store/memory-store.js';
import type { PasskeyRecord } from '../store/types.js';
import type { UnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import { runIssuance } from './issuance.js';
import type { IssuanceDeps } from './issuance.js';
import { PRE_AUTHORIZED_GRANT, parseOffer } from './offer.js';

const NOW = 1_793_448_000_000;
const ISSUER = 'https://registry.test';
const RUNS = 100;

type CredentialMode = 'ok' | 'fresh_in_body' | 'same_in_body' | 'no_nonce_in_body' | 'always_error';
interface Attempt {
  metadataFails: boolean;
  tokenFails: boolean;
  credentialMode: CredentialMode;
}

const attemptArb: fc.Arbitrary<Attempt> = fc.record({
  metadataFails: fc.boolean(),
  tokenFails: fc.boolean(),
  credentialMode: fc.constantFrom<CredentialMode>('ok', 'fresh_in_body', 'same_in_body', 'no_nonce_in_body', 'always_error'),
});

const nonceOf = (body: string): string => {
  const jwt = (JSON.parse(body) as { proof: { jwt: string } }).proof.jwt;
  const payload = JSON.parse(Buffer.from(jwt.split('.')[1] as string, 'base64url').toString()) as { nonce: string };
  return payload.nonce;
};

async function run(code: string, plan: Attempt[]) {
  const store = new MemoryKeyStore();
  const key = await generateProtectedKey('policy');
  const did = ownerDidFromJwk(key.publicJwk);
  const passkey: PasskeyRecord = { credentialId: new Uint8Array([1]), rpId: 'w.test', mode: 'policy', prfSupported: false };
  await store.createOwnerIfAbsent(
    { mode: 'policy', privateKey: key.privateKey, publicJwk: key.publicJwk, did, createdAt: NOW },
    passkey,
  );
  const ledger = new GrantLedger();
  const gate: UnlockGate = {
    mode: async () => 'policy',
    request: async (steps) => ({ ok: true, grant: ledger.mint(steps, NOW) }),
  };

  let current: Attempt = plan[0] as Attempt;
  let counter = 0;
  const freshNonce = (): string => `n-${++counter}`;
  const tokenCodes: string[] = [];
  const proofNonces: string[] = [];
  const j = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

  const stub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    switch (url) {
      case `${ISSUER}/.well-known/openid-credential-issuer`:
        if (current.metadataFails) return j({ error: 'server_error' }, 500);
        return j({
          credential_issuer: ISSUER,
          credential_endpoint: `${ISSUER}/credential`,
          nonce_endpoint: `${ISSUER}/nonce`,
        });
      case `${ISSUER}/.well-known/oauth-authorization-server`:
        return j({ issuer: ISSUER, token_endpoint: `${ISSUER}/token` });
      case `${ISSUER}/token`: {
        tokenCodes.push(new URLSearchParams(String(init?.body)).get('pre-authorized_code') ?? '');
        return current.tokenFails ? j({ error: 'invalid_grant' }, 400) : j({ access_token: 'at' });
      }
      case `${ISSUER}/nonce`:
        return j({ c_nonce: freshNonce() });
      case `${ISSUER}/credential`: {
        const sent = nonceOf(String(init?.body));
        proofNonces.push(sent);
        switch (current.credentialMode) {
          case 'ok':
            return j({ credential: 'cred~' });
          case 'fresh_in_body':
            return j({ error: 'invalid_nonce', c_nonce: freshNonce() }, 400);
          case 'same_in_body':
            return j({ error: 'invalid_nonce', c_nonce: sent }, 400);
          case 'no_nonce_in_body':
            return j({ error: 'use_fresh_nonce' }, 400);
          case 'always_error':
            return j({ error: 'invalid_nonce', c_nonce: freshNonce() }, 400);
        }
        return j({}, 500);
      }
      default:
        return j({}, 404);
    }
  }) as typeof fetch;

  const deps: IssuanceDeps = {
    config: { registryOrigin: ISSUER, registryDid: did },
    fetch: stub,
    gate,
    ledger,
    store,
    clock: () => NOW,
  };
  const parsed = parseOffer(
    JSON.stringify({
      credential_issuer: ISSUER,
      credential_configuration_ids: ['PersonCredential'],
      grants: { [PRE_AUTHORIZED_GRANT]: { 'pre-authorized_code': code } },
    }),
  );
  if (!parsed.ok) throw new Error('offer');
  const offer = parsed.value;

  const perRunNonces: string[][] = [];
  for (const attempt of plan) {
    current = attempt;
    const before = proofNonces.length;
    await runIssuance(offer, deps, { confirmReplace: async () => true });
    perRunNonces.push(proofNonces.slice(before));
  }
  return { tokenCodes, proofNonces, perRunNonces };
}

describe('issuance property tests', () => {
  it(
    'Feature: wallet, Property 12: A pre-authorized code and a nonce are used at most once. **Validates: Requirements 7.13, 7.14**',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.stringMatching(/^[a-zA-Z0-9_-]{8,24}$/),
          fc.array(attemptArb, { minLength: 1, maxLength: 6 }),
          async (code, plan) => {
            const { tokenCodes, proofNonces, perRunNonces } = await run(code, plan);
            // The code reaches the token endpoint at most once across all runs.
            if (tokenCodes.filter((c) => c === code).length > 1) return false;
            // Each nonce appears in at most one proof.
            if (new Set(proofNonces).size !== proofNonces.length) return false;
            // A run sends at most two proofs (first attempt plus one nonce retry).
            return perRunNonces.every((n) => n.length <= 2);
          },
        ),
        { numRuns: RUNS },
      );
    },
    120_000,
  );
});
