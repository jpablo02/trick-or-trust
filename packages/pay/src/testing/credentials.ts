// Test support only: P-256 keys generated at run time (WebCrypto) and credentials issued with the Seal.
// No key is printed, written to a fixture or kept beyond the test process.
import {
  issueBinding,
  issueMandate,
  jwkToDid,
  type Did,
  type MandateLimits,
  type PrivateJwk,
  type PublicJwk,
} from '@trick-or-trust/seal';

export interface TestKey {
  readonly privateJwk: PrivateJwk;
  readonly publicJwk: PublicJwk;
  readonly did: Did;
}

export async function makeKey(): Promise<TestKey> {
  const pair = await globalThis.crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = await globalThis.crypto.subtle.exportKey('jwk', pair.privateKey);
  if (jwk.x === undefined || jwk.y === undefined || jwk.d === undefined) throw new Error('key export failed');
  const publicJwk: PublicJwk = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
  const did = jwkToDid(publicJwk);
  if (!did.ok) throw new Error('did derivation failed');
  return { privateJwk: { ...publicJwk, d: jwk.d }, publicJwk, did: did.value };
}

export async function bindingFor(owner: TestKey, agentDid: Did, now: number): Promise<{ credential: string; id: string }> {
  const issued = await issueBinding({ ownerKey: owner.privateJwk, agentDid, expiresAt: now + 86_400_000 }, { clock: () => now });
  if (!issued.ok) throw new Error(`binding not issued: ${issued.reason}`);
  return issued.value;
}

export async function mandateFor(
  owner: TestKey,
  agentDid: Did,
  limits: MandateLimits,
  now: number,
  expiresAt: number = Math.min(limits.notAfter, now + 86_400_000),
): Promise<{ credential: string; id: string }> {
  const issued = await issueMandate({ ownerKey: owner.privateJwk, agentDid, limits, expiresAt }, { clock: () => now });
  if (!issued.ok) throw new Error(`mandate not issued: ${issued.reason}`);
  return issued.value;
}
