// Test support only: never imported by production code.
// Builds honest and faulty `Signer`s. Every Signer records the argument list of each `sign` call in `calls`.
import { base64url, exportJWK } from 'jose';
import { signEs256 } from '../platform.js';
import type { PublicJwk, Signer } from '../types.js';
import type { KeyPair } from './arbitraries.js';

/** A Signer that records every argument list passed to `sign`. */
export type RecordingSigner = Signer & { readonly calls: unknown[][] };

/** Descriptor of one way a Signer can misbehave. Named `SignerFaultSpec` to avoid the internal `SignerFault` class. */
export type SignerFaultSpec =
  | { kind: 'throw-sync'; value: unknown }
  | { kind: 'reject'; value: unknown }
  | { kind: 'non-string'; value: unknown }
  | { kind: 'not-base64url' | 'padded' | 'empty' }
  | { kind: 'wrong-length'; bytes: number }
  | { kind: 'random-64' }
  | { kind: 'signed-other-data' }
  | { kind: 'bit-flip'; bit: number }
  | { kind: 'wrong-key'; key: KeyPair }
  | { kind: 'never-settles' };

function recording(
  publicJwk: PublicJwk,
  impl: (data: string) => Promise<string>,
): RecordingSigner {
  const calls: unknown[][] = [];
  return {
    publicJwk,
    calls,
    sign: (...args: unknown[]): Promise<string> => {
      calls.push(args);
      return impl(args[0] as string);
    },
  } as RecordingSigner;
}

/** Honest Signer backed by an exportable key pair. */
export function signerFromPrivateJwk(pair: KeyPair): RecordingSigner {
  const publicJwk: PublicJwk = { kty: 'EC', crv: 'P-256', x: pair.publicJwk.x, y: pair.publicJwk.y };
  return recording(publicJwk, (data) => signEs256(data, pair.privateJwk));
}

/** Honest Signer backed by a non-extractable WebCrypto key. `publicJwk` comes from `exportKey`. */
export async function signerFromCryptoKey(): Promise<RecordingSigner> {
  const subtle = globalThis.crypto.subtle;
  const { privateKey, publicKey } = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const jwk = await exportJWK(publicKey);
  const publicJwk: PublicJwk = { kty: 'EC', crv: 'P-256', x: jwk.x as string, y: jwk.y as string };
  return recording(publicJwk, async (data) => {
    const sig = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, new TextEncoder().encode(data));
    return base64url.encode(new Uint8Array(sig));
  });
}

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  // getRandomValues is limited to 65536 bytes per call
  for (let i = 0; i < n; i += 65536) globalThis.crypto.getRandomValues(out.subarray(i, Math.min(n, i + 65536)));
  return out;
}

/** Bytes of the given length that are never a valid 64-byte signature. DER-shaped (0x30 prefix) when long enough. */
function wrongLengthBytes(n: number): Uint8Array {
  const out = randomBytes(n);
  if (n >= 2) {
    out[0] = 0x30;
    out[1] = Math.min(n - 2, 255);
  }
  return out;
}

/** Wraps an honest `base` Signer so that `sign` misbehaves as described by `fault`. `publicJwk` stays the base key's. */
export function faultySigner(base: Signer, fault: SignerFaultSpec): RecordingSigner {
  const calls: unknown[][] = [];
  const honest = async (data: string): Promise<string> => base.sign(data);
  const flip = async (data: string, bit: number): Promise<string> => {
    const bytes = base64url.decode(await honest(data));
    const i = ((bit % (bytes.length * 8)) + bytes.length * 8) % (bytes.length * 8);
    bytes[i >> 3] = (bytes[i >> 3] as number) ^ (1 << (i & 7));
    return base64url.encode(bytes);
  };
  const run = (data: string): Promise<unknown> | unknown => {
    switch (fault.kind) {
      case 'throw-sync':
        throw fault.value;
      case 'reject':
        return Promise.reject(fault.value);
      case 'non-string':
        return Promise.resolve(fault.value);
      case 'not-base64url':
        return Promise.resolve('not base64url!!');
      case 'padded':
        return honest(data).then((s) => `${s}==`);
      case 'empty':
        return Promise.resolve('');
      case 'wrong-length':
        return Promise.resolve(base64url.encode(wrongLengthBytes(fault.bytes)));
      case 'random-64':
        return Promise.resolve(base64url.encode(randomBytes(64)));
      case 'signed-other-data':
        return honest(`${data}x`);
      case 'bit-flip':
        return flip(data, fault.bit);
      case 'wrong-key':
        return signEs256(data, fault.key.privateJwk);
      case 'never-settles':
        return new Promise<string>(() => {});
    }
  };
  return {
    publicJwk: base.publicJwk,
    calls,
    sign: (...args: unknown[]): Promise<string> => {
      calls.push(args);
      return run(args[0] as string) as Promise<string>;
    },
  } as RecordingSigner;
}
