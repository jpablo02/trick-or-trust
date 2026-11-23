import { browserSupportsWebAuthn, platformAuthenticatorIsAvailable } from '@simplewebauthn/browser';
import { jwkToDid } from '@trick-or-trust/seal';
import type { Did, PublicJwk } from '@trick-or-trust/seal';

/**
 * Owner key protection. This is the only module that generates, wraps or unwraps the
 * Owner key. It uses WebCrypto only: no custom cryptography.
 */

export type MissingCapability = 'es256' | 'aes-gcm' | 'hkdf' | 'indexeddb' | 'webauthn';

export type PlatformCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: MissingCapability; readonly message: string };

export interface PrfProtectedKey {
  readonly mode: 'prf';
  readonly wrapped: Uint8Array;
  readonly iv: Uint8Array;
  readonly publicJwk: PublicJwk;
}

export interface PolicyProtectedKey {
  readonly mode: 'policy';
  /** Non-extractable, usages ['sign'] only. */
  readonly privateKey: CryptoKey;
  readonly publicJwk: PublicJwk;
}

export type ProtectedKey = PrfProtectedKey | PolicyProtectedKey;

const IV_BYTES = 12;
const HKDF_INFO = new TextEncoder().encode('trick-or-trust/wallet/owner-key-wrap/v1');
const EC_PARAMS = { name: 'ECDSA', namedCurve: 'P-256' } as const;

const MISSING_MESSAGES: Record<MissingCapability, string> = {
  es256: 'This browser cannot do ES256 (ECDSA P-256) signatures.',
  'aes-gcm': 'This browser cannot do AES-GCM encryption.',
  hkdf: 'This browser cannot do HKDF key derivation.',
  indexeddb: 'This browser has no IndexedDB storage.',
  webauthn: 'This browser has no WebAuthn passkey support with a built-in (platform) authenticator. Try Microsoft Edge or Google Chrome.',
};

function missing(reason: MissingCapability): PlatformCheck {
  return { ok: false, reason, message: MISSING_MESSAGES[reason] };
}

async function works(probe: () => Promise<unknown>): Promise<boolean> {
  try {
    await probe();
    return true;
  } catch {
    return false;
  }
}

/** Checks every capability setup needs. Creates nothing persistent. Names the first missing one. */
export async function checkPlatform(): Promise<PlatformCheck> {
  const subtle: SubtleCrypto | undefined = globalThis.crypto?.subtle;
  if (!subtle) return missing('es256');

  if (!(await works(() => subtle.generateKey(EC_PARAMS, false, ['sign', 'verify'])))) {
    return missing('es256');
  }
  if (
    !(await works(() =>
      subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['wrapKey', 'unwrapKey']),
    ))
  ) {
    return missing('aes-gcm');
  }
  if (!(await works(() => subtle.importKey('raw', new Uint8Array(32), 'HKDF', false, ['deriveKey'])))) {
    return missing('hkdf');
  }
  if (typeof globalThis.indexedDB === 'undefined' || globalThis.indexedDB === null) {
    return missing('indexeddb');
  }
  try {
    if (!browserSupportsWebAuthn() || !(await platformAuthenticatorIsAvailable())) {
      return missing('webauthn');
    }
  } catch {
    return missing('webauthn');
  }
  return { ok: true };
}

function bytes(data: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(data);
}

async function deriveWrapKey(prfOutput: Uint8Array, hkdfSalt: Uint8Array): Promise<CryptoKey> {
  const subtle = crypto.subtle;
  const material = await subtle.importKey('raw', bytes(prfOutput), 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: bytes(hkdfSalt), info: HKDF_INFO },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['wrapKey', 'unwrapKey'],
  );
}

async function exportPublicJwk(publicKey: CryptoKey): Promise<PublicJwk> {
  const jwk = await crypto.subtle.exportKey('jwk', publicKey);
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string') {
    throw new Error('unexpected_public_key');
  }
  return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
}

/**
 * PRF_Mode: generates the key pair, wraps the private key with an AES-GCM key derived from
 * the PRF output, and returns only the wrapped bytes, the IV and the public JWK.
 * Policy_Mode: generates a non-extractable key.
 */
export function generateProtectedKey(
  mode: 'prf',
  prfOutput: Uint8Array,
  hkdfSalt: Uint8Array,
): Promise<PrfProtectedKey>;
export function generateProtectedKey(mode: 'policy'): Promise<PolicyProtectedKey>;
export async function generateProtectedKey(
  mode: 'prf' | 'policy',
  prfOutput?: Uint8Array,
  hkdfSalt?: Uint8Array,
): Promise<ProtectedKey> {
  const subtle = crypto.subtle;
  if (mode === 'policy') {
    const pair = await subtle.generateKey(EC_PARAMS, false, ['sign', 'verify']);
    return { mode, privateKey: pair.privateKey, publicJwk: await exportPublicJwk(pair.publicKey) };
  }
  if (!prfOutput || !hkdfSalt) throw new Error('prf_inputs_missing');
  const wrapKey = await deriveWrapKey(prfOutput, hkdfSalt);
  const pair = await subtle.generateKey(EC_PARAMS, true, ['sign', 'verify']);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const wrapped = new Uint8Array(
    await subtle.wrapKey('pkcs8', pair.privateKey, wrapKey, { name: 'AES-GCM', iv }),
  );
  const publicJwk = await exportPublicJwk(pair.publicKey);
  // `pair` and `wrapKey` go out of scope here; nothing else references them.
  return { mode, wrapped, iv, publicJwk };
}

/** Unwraps the Owner key as a non-extractable signing key. Rejects on a wrong PRF output. */
export function unwrapOwnerKey(
  rec: Pick<PrfProtectedKey, 'wrapped' | 'iv'>,
  prfOutput: Uint8Array,
  hkdfSalt: Uint8Array,
): Promise<CryptoKey> {
  return deriveWrapKey(prfOutput, hkdfSalt).then((unwrapKey) =>
    crypto.subtle.unwrapKey(
      'pkcs8',
      bytes(rec.wrapped),
      unwrapKey,
      { name: 'AES-GCM', iv: bytes(rec.iv) },
      EC_PARAMS,
      false,
      ['sign'],
    ),
  );
}

/** Derives the Owner_Did from the public JWK with the Seal. */
export function ownerDidFromJwk(publicJwk: PublicJwk): Did {
  const r = jwkToDid(publicJwk);
  if (!r.ok) throw new Error(`invalid_public_jwk:${r.reason}`);
  return r.value;
}
