import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, verify } from 'node:crypto';
import { SdJwtVcInstance } from '@sd-jwt/sd-jwt-vc';
import { isPublicJwk } from './did.js';
import { fail } from './reasons.js';
import type { Instant, PrivateJwk, PublicJwk, Result } from './types.js';

/**
 * Adapter over `@sd-jwt/sd-jwt-vc`. This is the only module that imports `@sd-jwt/*`.
 *
 * Time handling: the public surface of the Seal uses epoch milliseconds (`Instant`). JWT claims use
 * epoch seconds. All conversion happens in this file. Seconds are rounded down on write.
 *
 * Time checks on the issuer JWT use the `now` passed by the caller (the injected Clock), never the
 * library's wall clock. Expiry is exclusive: a credential is expired at `now >= exp`.
 */

const SIGN_ALG = 'ES256';
const HASH_ALG = 'sha-256';
const SALT_BYTES = 16;
const ID_BYTES = 16;
const MAX_ID_ATTEMPTS = 3;
/** Allowance handed to the library for the KB-JWT pass; must be >= the Seal's KB future skew. */
const KB_LIBRARY_SKEW_SECONDS = 60;

// ---- time conversion (confined to this module) ----

const toSeconds = (ms: Instant): number => Math.floor(ms / 1000);
const toMillis = (seconds: number): Instant => seconds * 1000;

// ---- key material and primitives (node:crypto, no custom crypto) ----

function privateKeyObject(jwk: PrivateJwk) {
  return createPrivateKey({
    key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d },
    format: 'jwk',
  });
}

function publicKeyObject(jwk: PublicJwk) {
  return createPublicKey({
    key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
    format: 'jwk',
  });
}

/** Builds an ES256 signer: returns the base64url signature (IEEE P1363 r||s) of `data`. */
function makeSigner(key: PrivateJwk): (data: string) => string {
  const keyObject = privateKeyObject(key);
  return (data) =>
    sign('sha256', Buffer.from(data), { key: keyObject, dsaEncoding: 'ieee-p1363' }).toString(
      'base64url',
    );
}

/** Verifies an ES256 signature (base64url, IEEE P1363) over `data`. Never throws. */
function verifyEs256(data: string, sig: string, key: PublicJwk): boolean {
  try {
    return verify(
      'sha256',
      Buffer.from(data),
      { key: publicKeyObject(key), dsaEncoding: 'ieee-p1363' },
      Buffer.from(sig, 'base64url'),
    );
  } catch {
    return false;
  }
}

function hasher(data: string | ArrayBuffer, alg: string): Uint8Array {
  if (alg.toLowerCase() !== HASH_ALG) throw new Error('unsupported hash algorithm');
  const input = typeof data === 'string' ? Buffer.from(data) : Buffer.from(new Uint8Array(data));
  return new Uint8Array(createHash('sha256').update(input).digest());
}

function saltGenerator(): string {
  return randomBytes(SALT_BYTES).toString('base64url');
}

const noNetwork = (): never => {
  throw new Error('network access is disabled in the Seal');
};

type KeyResolver = (issuer: string | undefined) => PublicJwk | undefined;

interface InstanceKeys {
  readonly signKey?: PrivateJwk | undefined;
  readonly kbSignKey?: PrivateJwk | undefined;
  readonly resolveIssuerKey?: KeyResolver;
}

function decodeSegment(segment: string | undefined): Record<string, unknown> | undefined {
  if (segment === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Builds an `SdJwtVcInstance` from injected key material. No network fetchers are usable. */
function buildInstance(keys: InstanceKeys): SdJwtVcInstance {
  const { signKey, kbSignKey, resolveIssuerKey } = keys;
  return new SdJwtVcInstance({
    hasher,
    hashAlg: HASH_ALG,
    saltGenerator,
    signAlg: SIGN_ALG,
    kbSignAlg: SIGN_ALG,
    ...(signKey ? { signer: makeSigner(signKey) } : {}),
    ...(kbSignKey ? { kbSigner: makeSigner(kbSignKey) } : {}),
    verifier: (data: string, sig: string) => {
      if (!resolveIssuerKey) return false;
      const issuer = decodeSegment(data.split('.')[1])?.['iss'];
      const key = resolveIssuerKey(typeof issuer === 'string' ? issuer : undefined);
      return key !== undefined && verifyEs256(data, sig, key);
    },
    kbVerifier: (data: string, sig: string, payload: { cnf?: { jwk: unknown } }) => {
      const jwk = payload.cnf?.jwk;
      return isPublicJwk(jwk) && verifyEs256(data, sig, jwk);
    },
    statusListFetcher: noNetwork,
    vctFetcher: noNetwork,
    fetch: noNetwork,
  } as never);
}

// ---- credential ids ----

/** Ids handed out by this process, kept to guarantee local uniqueness. */
const issuedIds = new Set<string>();

/** Returns a fresh 128-bit base64url id, retrying at most 3 times on a local repeat. */
export function newCredentialId(random: () => string = randomId): string {
  for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt += 1) {
    const id = random();
    if (!issuedIds.has(id)) {
      issuedIds.add(id);
      return id;
    }
  }
  throw new Error('could not generate a unique credential id');
}

function randomId(): string {
  return randomBytes(ID_BYTES).toString('base64url');
}

// ---- issue ----

export interface IssueArgs {
  readonly issuerKey: PrivateJwk;
  readonly vct: string;
  readonly iss: string;
  readonly sub: string;
  readonly issuedAt: Instant;
  readonly expiresAt: Instant;
  /** Confirmation key, written as `cnf.jwk`. */
  readonly cnf?: PublicJwk;
  /** Additional claims. Protected claims (`iss`, `sub`, `vct`, `iat`, `exp`, `jti`, `cnf`) win over these. */
  readonly claims?: Readonly<Record<string, unknown>>;
  /** Names of top-level claims to make selectively disclosable. */
  readonly disclosable?: readonly string[];
  /** Override of the random id source (tests only). */
  readonly randomId?: () => string;
}

export interface IssuedCredential {
  readonly credential: string;
  readonly id: string;
}

/** Issues an SD-JWT VC signed with ES256. Throws on library failure; callers sit behind `guard`. */
export async function issueCredential(args: IssueArgs): Promise<IssuedCredential> {
  const id = newCredentialId(args.randomId);
  const payload: Record<string, unknown> = {
    ...args.claims,
    vct: args.vct,
    iss: args.iss,
    sub: args.sub,
    jti: id,
    iat: toSeconds(args.issuedAt),
    exp: toSeconds(args.expiresAt),
    ...(args.cnf ? { cnf: { jwk: args.cnf } } : {}),
  };
  const instance = buildInstance({ signKey: args.issuerKey });
  const disclosable = [...(args.disclosable ?? [])];
  const credential = await instance.issue(
    payload as never,
    (disclosable.length > 0 ? { _sd: disclosable } : undefined) as never,
  );
  return { credential, id };
}

// ---- present ----

export interface PresentArgs {
  readonly credential: string;
  /** Names of selectively disclosable claims to reveal. */
  readonly disclose: readonly string[];
  /** When set, a KB-JWT is appended, signed by `key`. */
  readonly keyBinding?: {
    readonly key: PrivateJwk;
    readonly nonce: string;
    readonly audience: string;
    readonly issuedAt: Instant;
  };
}

/**
 * Builds a presentation revealing exactly `disclose`. Returns `claim_not_found` when a requested
 * claim is not a disclosable claim of the credential, and `invalid_input` for an unreadable credential.
 */
export async function presentCredential(args: PresentArgs): Promise<Result<string>> {
  const instance = buildInstance({ kbSignKey: args.keyBinding?.key });
  let available: string[];
  try {
    available = await instance.presentableKeys(args.credential);
  } catch {
    return fail('invalid_input');
  }
  if (args.disclose.some((name) => !available.includes(name))) return fail('claim_not_found');
  const frame: Record<string, boolean> = {};
  for (const name of args.disclose) frame[name] = true;
  try {
    const kb = args.keyBinding;
    const presentation = await instance.present(args.credential, frame as never, {
      ...(kb
        ? {
            kb: {
              payload: { iat: toSeconds(kb.issuedAt), aud: kb.audience, nonce: kb.nonce },
            },
          }
        : {}),
    });
    return { ok: true, value: presentation };
  } catch {
    return fail('invalid_input');
  }
}

// ---- verify ----

export type SdJwtFailureKind =
  | 'malformed'
  | 'signature'
  | 'expired'
  | 'not_yet_valid'
  | 'kb_missing'
  | 'kb_invalid'
  | 'kb_time';

export interface VerifyArgs {
  /** Credential or presentation, in SD-JWT compact form. */
  readonly token: string;
  /** Resolves the issuer public key from the `iss` claim. Return `undefined` for an unknown issuer. */
  readonly resolveIssuerKey: KeyResolver;
  readonly now: Instant;
  /** Expected `vct`, checked by the library. */
  readonly vct?: string;
  /** When true, a KB-JWT must be present and valid against the credential's `cnf.jwk`. */
  readonly requireKeyBinding?: boolean;
}

export interface VerifiedKeyBinding {
  readonly issuedAt: Instant;
  readonly audience: string;
  readonly nonce: string;
}

export interface VerifiedToken {
  /** All disclosed claims, with registered claims as in the JWT (`iat`, `exp` in seconds). */
  readonly claims: Record<string, unknown>;
  readonly header: Record<string, unknown>;
  readonly issuedAt: Instant | undefined;
  readonly expiresAt: Instant | undefined;
  /** Present when a KB-JWT was required and verified. Audience and nonce are NOT compared here. */
  readonly keyBinding?: VerifiedKeyBinding;
}

export type VerifyOutcome =
  | { readonly ok: true; readonly value: VerifiedToken }
  | { readonly ok: false; readonly kind: SdJwtFailureKind };

function classify(codes: readonly string[], fallback: SdJwtFailureKind): SdJwtFailureKind {
  const has = (c: string) => codes.includes(c);
  if (has('INVALID_SD_JWT') || has('INVALID_JWT_FORMAT')) return 'malformed';
  if (has('INVALID_JWT_SIGNATURE') || has('VERIFIER_NOT_FOUND')) return 'signature';
  if (has('JWT_EXPIRED')) return 'expired';
  if (has('JWT_NOT_YET_VALID') || has('JWT_TOO_OLD')) return 'not_yet_valid';
  if (has('KEY_BINDING_JWT_MISSING')) return 'kb_missing';
  if (
    has('KEY_BINDING_JWT_NOT_YET_VALID') ||
    has('KEY_BINDING_JWT_EXPIRED') ||
    has('KEY_BINDING_JWT_TOO_OLD')
  )
    return 'kb_time';
  if (codes.some((c) => c.startsWith('KEY_BINDING'))) return 'kb_invalid';
  // Verifier callbacks that return false surface as generic errors.
  return fallback;
}

/** Splits a token into its KB-JWT segment, if any (the last `~` segment, when non-empty). */
function kbSegment(token: string): string | undefined {
  if (!token.includes('~')) return undefined;
  const last = token.slice(token.lastIndexOf('~') + 1);
  return last.length > 0 ? last : undefined;
}

/**
 * Verifies an SD-JWT VC or presentation. Returns plain data and never throws.
 * Signature is checked first; the expiry check uses `now` and is exclusive (`now >= exp` is expired).
 */
export async function verifyToken(args: VerifyArgs): Promise<VerifyOutcome> {
  try {
    const instance = buildInstance({ resolveIssuerKey: args.resolveIssuerKey });
    const wantKb = args.requireKeyBinding === true;
    const kb = wantKb ? kbSegment(args.token) : undefined;
    if (wantKb && kb === undefined) return { ok: false, kind: 'kb_missing' };
    // The library compares the KB nonce with the one we hand it. We hand it the nonce carried by
    // the KB-JWT itself so that nonce and audience mismatches stay distinguishable for the caller.
    const kbNonce = kb !== undefined ? decodeSegment(kb.split('.')[1])?.['nonce'] : undefined;
    if (wantKb && typeof kbNonce !== 'string') return { ok: false, kind: 'kb_invalid' };

    const baseOptions = {
      currentDate: toSeconds(args.now),
      disableStatusVerification: true,
      allowedIssuerAlgorithms: [SIGN_ALG],
      allowedKeyBindingAlgorithms: [SIGN_ALG],
      ...(args.vct !== undefined ? { expectedVct: args.vct } : {}),
    };
    const codesOf = (errors: readonly { code: string }[]) => errors.map((e) => e.code);
    if (wantKb) {
      // Pass 1: issuer part only, so that issuer failures are never reported as key-binding failures.
      const issuerPart = args.token.slice(0, args.token.lastIndexOf('~') + 1);
      const first = await instance.safeVerify(issuerPart, baseOptions as never);
      if (!first.success) return { ok: false, kind: classify(codesOf(first.errors), 'signature') };
    }
    // Pass 2 gives the library a skew so a slightly-future KB `iat` is not rejected by it. The
    // caller (presentation.ts) applies the exact KB window. Issuer time checks stay exact: pass 1
    // already enforced them without skew, and `exp` is re-checked exactly below.
    const options = {
      ...baseOptions,
      ...(wantKb ? { skewSeconds: KB_LIBRARY_SKEW_SECONDS } : {}),
      ...(wantKb && typeof kbNonce === 'string' ? { keyBindingNonce: kbNonce } : {}),
    };
    const result = await instance.safeVerify(args.token, options as never);
    if (!result.success) {
      const kind = classify(codesOf(result.errors), wantKb ? 'kb_invalid' : 'signature');
      // The issuer part already passed in pass 1, so a signature error here is the KB-JWT's.
      return { ok: false, kind: wantKb && (kind === 'signature' || kind === 'malformed') ? 'kb_invalid' : kind };
    }
    const data = result.data as {
      payload: Record<string, unknown>;
      header?: Record<string, unknown>;
      kb?: { payload: { iat: number; aud: string; nonce: string } };
    };
    const claims = data.payload;
    const exp = typeof claims['exp'] === 'number' ? claims['exp'] : undefined;
    const iat = typeof claims['iat'] === 'number' ? claims['iat'] : undefined;
    // Exact-instant expiry: the library treats `exp == now` as valid, the Seal does not.
    if (exp !== undefined && args.now >= toMillis(exp)) return { ok: false, kind: 'expired' };
    const keyBinding: VerifiedKeyBinding | undefined = data.kb
      ? {
          issuedAt: toMillis(data.kb.payload.iat),
          audience: data.kb.payload.aud,
          nonce: data.kb.payload.nonce,
        }
      : undefined;
    return {
      ok: true,
      value: {
        claims,
        header: data.header ?? {},
        issuedAt: iat !== undefined ? toMillis(iat) : undefined,
        expiresAt: exp !== undefined ? toMillis(exp) : undefined,
        ...(keyBinding ? { keyBinding } : {}),
      },
    };
  } catch {
    return { ok: false, kind: 'malformed' };
  }
}
