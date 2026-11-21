// Test_Wallet: test-only helper that plays the owner's wallet against the Registry.
// It builds valid and deliberately broken Proof_JWTs and drives the HTTP routes
// through `app.request`. Not imported by production code.
import { webcrypto } from 'node:crypto';
import { exportJWK, generateKeyPair } from 'jose';
import { jwkToDid } from '@trick-or-trust/seal';
import type { Did, PrivateJwk, PublicJwk } from '@trick-or-trust/seal';
import { PROOF_TYP } from './proof.js';

/** Minimal shape of a Hono app; createApp may not exist yet. */
export interface RequestableApp {
  request: (input: string, init?: RequestInit) => Response | Promise<Response>;
}

export interface TestWallet {
  privateJwk: PrivateJwk;
  publicJwk: PublicJwk;
  did: Did;
}

export type ProofMutation =
  | 'wrong_signer'
  | 'bad_alg'
  | 'bad_typ'
  | 'bad_kid'
  | 'missing_kid'
  | 'wrong_aud'
  | 'future_iat'
  | 'embedded_private_key';

export interface ProofOptions {
  /** Registry base URL, used as `aud`. */
  audience: string;
  /** Epoch ms used for `iat`. */
  now: number;
  nonce: string;
  mutation?: ProofMutation;
  /** Wallet used as the actual signer when `mutation` is `wrong_signer`. */
  otherSigner?: TestWallet;
}

const FUTURE_IAT_SKEW_SECONDS = 3600;

function b64url(input: Uint8Array | string): string {
  return Buffer.from(input as string | Uint8Array as never).toString('base64url');
}

/** Creates a fresh ES256 owner wallet with a `did:jwk` identifier. */
export async function createTestWallet(): Promise<TestWallet> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const full = await exportJWK(privateKey);
  const privateJwk = { kty: 'EC', crv: 'P-256', x: full.x, y: full.y, d: full.d } as PrivateJwk;
  const publicJwk: PublicJwk = { kty: 'EC', crv: 'P-256', x: privateJwk.x, y: privateJwk.y };
  const did = jwkToDid(publicJwk);
  if (!did.ok) throw new Error('test wallet: could not derive did:jwk');
  return { privateJwk, publicJwk, did: did.value };
}

/** Signs `header.payload` with ES256 using any header, so tests can forge bad ones. */
async function signRaw(
  signer: TestWallet,
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): Promise<string> {
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const key = await webcrypto.subtle.importKey(
    'jwk',
    signer.privateJwk as unknown as webcrypto.JsonWebKey,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const sig = await webcrypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    new TextEncoder().encode(input),
  );
  return `${input}.${b64url(new Uint8Array(sig))}`;
}

/** Builds a Proof_JWT for `wallet`. With no mutation the proof is valid. */
export async function buildProof(wallet: TestWallet, opts: ProofOptions): Promise<string> {
  const header: Record<string, unknown> = { typ: PROOF_TYP, alg: 'ES256', kid: wallet.did };
  const payload: Record<string, unknown> = {
    aud: opts.audience,
    iat: Math.floor(opts.now / 1000),
    nonce: opts.nonce,
  };
  let signer = wallet;

  switch (opts.mutation) {
    case 'wrong_signer':
      signer = opts.otherSigner ?? (await createTestWallet());
      break;
    case 'bad_alg':
      header['alg'] = 'ES384';
      break;
    case 'bad_typ':
      header['typ'] = 'JWT';
      break;
    case 'bad_kid':
      header['kid'] = 'not-a-did';
      break;
    case 'missing_kid':
      delete header['kid'];
      break;
    case 'wrong_aud':
      payload['aud'] = `${opts.audience}/other`;
      break;
    case 'future_iat':
      payload['iat'] = Math.floor(opts.now / 1000) + FUTURE_IAT_SKEW_SECONDS;
      break;
    case 'embedded_private_key':
      header['jwk'] = wallet.privateJwk;
      break;
    case undefined:
      break;
  }
  return signRaw(signer, header, payload);
}

function post(app: RequestableApp, path: string, init: RequestInit): Promise<Response> {
  return Promise.resolve(app.request(path, { method: 'POST', ...init }));
}

/** Redeems a Pre_Authorized_Code at `POST /token` (form-encoded). */
export function redeemCode(app: RequestableApp, code: string): Promise<Response> {
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:pre-authorized_code',
    'pre-authorized_code': code,
  });
  return post(app, '/token', {
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
}

export interface TokenGrant {
  accessToken: string;
  cNonce: string;
}

/** Redeems a code and returns the Access_Token and the token-response C_Nonce. Throws on failure. */
export async function redeemForGrant(app: RequestableApp, code: string): Promise<TokenGrant> {
  const res = await redeemCode(app, code);
  const json = (await res.json()) as { access_token?: unknown; c_nonce?: unknown };
  if (res.status !== 200 || typeof json.access_token !== 'string' || typeof json.c_nonce !== 'string') {
    throw new Error(`test wallet: token redemption failed with status ${res.status}`);
  }
  return { accessToken: json.access_token, cNonce: json.c_nonce };
}

/** Fetches a C_Nonce from `POST /nonce`. Throws on failure. */
export async function fetchNonce(app: RequestableApp, headers?: Record<string, string>): Promise<string> {
  const res = await post(app, '/nonce', headers ? { headers } : {});
  const json = (await res.json()) as { c_nonce?: unknown };
  if (res.status !== 200 || typeof json.c_nonce !== 'string') {
    throw new Error(`test wallet: nonce request failed with status ${res.status}`);
  }
  return json.c_nonce;
}

export interface CredentialRequestOptions {
  /** Sent as `Authorization: Bearer <token>` when set. */
  accessToken?: string;
  /** Proof_JWT sent as `proof.jwt` (or `proofs.jwt[0]` when `useProofsArray`). */
  proof?: string;
  useProofsArray?: boolean;
  /** Overrides the default `credential_configuration_id: 'PersonCredential'`. */
  body?: Record<string, unknown>;
}

/** Calls `POST /credential`. Returns the raw response so tests can inspect errors. */
export function requestCredential(app: RequestableApp, opts: CredentialRequestOptions): Promise<Response> {
  const body: Record<string, unknown> = opts.body ?? { credential_configuration_id: 'PersonCredential' };
  if (!opts.body && opts.proof !== undefined) {
    if (opts.useProofsArray) body['proofs'] = { jwt: [opts.proof] };
    else {
      body['proof'] = { proof_type: 'jwt', jwt: opts.proof };
    }
  }
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (opts.accessToken !== undefined) headers['authorization'] = `Bearer ${opts.accessToken}`;
  return post(app, '/credential', { headers, body: JSON.stringify(body) });
}
