import { webcrypto } from 'node:crypto';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { PROOF_TYP, verifyProofJwt } from './proof.js';
import { buildProof, createTestWallet } from './test-wallet.js';
import type { TestWallet } from './test-wallet.js';

// Feature: registry, Property 11: Malformed proof headers and keys are rejected
// **Validates: Requirements 7.3, 7.4, 7.6, 12.7**

const ISSUER = 'https://registry.example.test';
const NOW = 1_800_000_000_000;
const RUNS = { numRuns: 100 };

const b64url = (s: string | Uint8Array): string => Buffer.from(s).toString('base64url');

let wallet: TestWallet;

beforeAll(async () => {
  wallet = await createTestWallet();
});

/** Signs header.payload with the wallet's P-256 key, accepting any header. */
async function forge(header: Record<string, unknown>): Promise<string> {
  const payload = { aud: ISSUER, iat: Math.floor(NOW / 1000), nonce: 'n-1' };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const key = await webcrypto.subtle.importKey(
    'jwk',
    wallet.privateJwk as unknown as webcrypto.JsonWebKey,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const sig = await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(input));
  return `${input}.${b64url(new Uint8Array(sig))}`;
}

const goodHeader = (): Record<string, unknown> => ({ typ: PROOF_TYP, alg: 'ES256', kid: wallet.did });
const didOf = (jwk: unknown): string => `did:jwk:${b64url(JSON.stringify(jwk))}`;

async function expectRejected(proof: string): Promise<void> {
  const res = await verifyProofJwt(proof, { issuer: ISSUER, now: NOW });
  expect(res).toEqual({ ok: false, error: 'invalid_proof' });
}

const badAlg = fc.oneof(
  fc.constantFrom('none', 'ES384', 'ES512', 'HS256', 'RS256', 'EdDSA', 'es256', ''),
  fc.string({ maxLength: 12 }).filter((s) => s !== 'ES256'),
  fc.constantFrom(null, 256, true, ['ES256']),
);

const badTyp = fc.oneof(
  fc.constantFrom(undefined, 'JWT', 'jwt', 'vc+sd-jwt', PROOF_TYP.toUpperCase(), `${PROOF_TYP} `, ''),
  fc.string({ maxLength: 20 }).filter((s) => s !== PROOF_TYP),
  fc.constantFrom(null, 1, false),
);

const badKid = fc.oneof(
  fc.constant({ kind: 'missing' as const }),
  fc.string({ maxLength: 30 }).map((v) => ({ kind: 'value' as const, v })), // random text, almost never a did:jwk
  fc.constantFrom('did:web:example.com', 'did:key:z6Mkabc', 'did:jwk:', 'did:jwk:!!!', 'did:jwk:e30').map((v) => ({
    kind: 'value' as const,
    v,
  })),
  fc.constantFrom(null, 7, {}, ['did:jwk:e30']).map((v) => ({ kind: 'raw' as const, v })),
  // did:jwk with a P-384 key
  fc.constant({ kind: 'jwk' as const, jwk: { kty: 'EC', crv: 'P-384', x: b64url(new Uint8Array(48).fill(1)), y: b64url(new Uint8Array(48).fill(2)) } }),
  // did:jwk with another key type or curve
  fc.constantFrom(
    { kty: 'OKP', crv: 'Ed25519', x: b64url(new Uint8Array(32).fill(3)) },
    { kty: 'EC', crv: 'secp256k1', x: b64url(new Uint8Array(32).fill(4)), y: b64url(new Uint8Array(32).fill(5)) },
    { kty: 'RSA', n: 'AQAB', e: 'AQAB' },
  ).map((jwk) => ({ kind: 'jwk' as const, jwk })),
  // did:jwk with malformed JSON or malformed coordinates
  fc.string({ maxLength: 30 }).map((s) => ({ kind: 'value' as const, v: `did:jwk:${b64url(s)}` })),
  fc.string({ minLength: 1, maxLength: 20 }).map((x) => ({
    kind: 'jwk' as const,
    jwk: { kty: 'EC', crv: 'P-256', x, y: x },
  })),
  // did:jwk that carries private material
  fc.constant({ kind: 'private' as const }),
);

const extraHeader = fc.constantFrom('jwk', 'x5c', 'jku', 'd');

describe('Property 11: malformed proof headers and keys are rejected', () => {
  it('control: a well-formed proof is accepted', async () => {
    const proof = await buildProof(wallet, { audience: ISSUER, now: NOW, nonce: 'n-1' });
    const res = await verifyProofJwt(proof, { issuer: ISSUER, now: NOW });
    expect(res.ok).toBe(true);
  });

  it('rejects any alg other than ES256', async () => {
    await fc.assert(
      fc.asyncProperty(badAlg, async (alg) => {
        await expectRejected(await forge({ ...goodHeader(), alg }));
      }),
      RUNS,
    );
  });

  it('rejects a wrong or missing typ', async () => {
    await fc.assert(
      fc.asyncProperty(badTyp, async (typ) => {
        const header = goodHeader();
        if (typ === undefined) delete header['typ'];
        else header['typ'] = typ;
        await expectRejected(await forge(header));
      }),
      RUNS,
    );
  });

  it('rejects a missing, non did:jwk, other-curve, malformed or private-material kid', async () => {
    await fc.assert(
      fc.asyncProperty(badKid, async (k) => {
        const header = goodHeader();
        if (k.kind === 'missing') delete header['kid'];
        else if (k.kind === 'value') header['kid'] = k.v;
        else if (k.kind === 'raw') header['kid'] = k.v;
        else if (k.kind === 'jwk') header['kid'] = didOf(k.jwk);
        else header['kid'] = didOf(wallet.privateJwk);
        await expectRejected(await forge(header));
      }),
      RUNS,
    );
  });

  it('rejects a header that embeds a key or private member, even with a valid signature', async () => {
    await fc.assert(
      fc.asyncProperty(extraHeader, fc.boolean(), async (name, usePrivate) => {
        const value: unknown =
          name === 'jwk' ? (usePrivate ? wallet.privateJwk : wallet.publicJwk)
          : name === 'x5c' ? ['MIIB']
          : name === 'jku' ? 'https://evil.example/keys'
          : wallet.privateJwk.d;
        await expectRejected(await forge({ ...goodHeader(), [name]: value }));
      }),
      RUNS,
    );
  });

  it('rejects the embedded_private_key mutation from the Test_Wallet', async () => {
    const proof = await buildProof(wallet, { audience: ISSUER, now: NOW, nonce: 'n-1', mutation: 'embedded_private_key' });
    await expectRejected(proof);
  });
});
