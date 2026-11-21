import { jwkToDid } from '@trick-or-trust/seal';

export interface TestKey {
  /** Non-extractable signing key, usages `['sign']`. */
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  /** Public JWK reduced to `kty, crv, x, y`. */
  publicJwk: { kty: 'EC'; crv: 'P-256'; x: string; y: string };
  did: string;
}

/**
 * Generates a real ECDSA P-256 key pair with native WebCrypto.
 * The private key is non-extractable, like the key the Signer receives.
 */
export async function generateTestKey(): Promise<TestKey> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'sign',
    'verify',
  ]);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const publicJwk = { kty: 'EC' as const, crv: 'P-256' as const, x: jwk.x as string, y: jwk.y as string };
  const did = jwkToDid(publicJwk);
  if (!did.ok) throw new Error('test key produced an invalid did:jwk');
  return { privateKey: pair.privateKey, publicKey: pair.publicKey, publicJwk, did: did.value };
}
