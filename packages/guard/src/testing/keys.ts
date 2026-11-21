// Test support only. Owner, attacker and agent keys, generated once per process with jose and cached.
import { jwkToDid, type Did, type PrivateJwk, type PublicJwk, type Signer } from '@trick-or-trust/seal';
import { exportJWK, generateKeyPair } from 'jose';

export interface TestKey {
  readonly privateJwk: PrivateJwk;
  readonly publicJwk: PublicJwk;
  readonly did: Did;
  readonly signer: Signer;
}

export type KeyName = 'owner' | 'attacker' | 'agent';

const cache = new Map<KeyName, Promise<TestKey>>();

async function build(): Promise<TestKey> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  if (jwk.x === undefined || jwk.y === undefined || jwk.d === undefined) throw new Error('key export failed');
  const publicJwk: PublicJwk = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
  const privateJwk: PrivateJwk = { ...publicJwk, d: jwk.d };
  const did = jwkToDid(publicJwk);
  if (!did.ok) throw new Error('did derivation failed');
  const subtle = globalThis.crypto.subtle;
  const cryptoKey = await subtle.importKey('jwk', privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const signer: Signer = {
    publicJwk,
    sign: async (data) => {
      const sig = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, cryptoKey, new TextEncoder().encode(data));
      return Buffer.from(new Uint8Array(sig)).toString('base64url');
    },
  };
  return { privateJwk, publicJwk, did: did.value, signer };
}

export function getKey(name: KeyName): Promise<TestKey> {
  let p = cache.get(name);
  if (p === undefined) {
    p = build();
    cache.set(name, p);
  }
  return p;
}

export const ownerKey = (): Promise<TestKey> => getKey('owner');
export const attackerKey = (): Promise<TestKey> => getKey('attacker');
export const agentKey = (): Promise<TestKey> => getKey('agent');
