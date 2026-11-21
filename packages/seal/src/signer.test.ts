import { base64url } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { signEs256, verifyEs256 } from './platform.js';
import { SignerFault, isCanonicalEs256Signature, resolveSigningKey, signWith } from './signer.js';
import { initKeyPool, keyPool } from './testing/arbitraries.js';
import type { KeyPair } from './testing/arbitraries.js';

const DATA = 'eyJhbGciOiJFUzI1NiJ9.eyJmb28iOiJiYXIifQ';

let a: KeyPair;
let b: KeyPair;

beforeAll(async () => {
  await initKeyPool();
  a = keyPool()[0] as KeyPair;
  b = keyPool()[1] as KeyPair;
});

/** Inline Signer over a PrivateJwk that records every call's arguments. */
function recordingSigner(
  pair: KeyPair,
  signingPair: KeyPair = pair,
): { signer: { publicJwk: KeyPair['publicJwk']; sign: (...args: string[]) => Promise<string> }; calls: unknown[][] } {
  const calls: unknown[][] = [];
  return {
    calls,
    signer: {
      publicJwk: pair.publicJwk,
      sign: (...args: string[]) => {
        calls.push(args);
        return signEs256(args[0] as string, signingPair.privateJwk);
      },
    },
  };
}

describe('resolveSigningKey', () => {
  it('returns undefined for garbage', () => {
    for (const v of [null, undefined, 42, 'x', [], {}, () => 1, { sign: 1 }, { d: '' }]) {
      expect(resolveSigningKey(v)).toBeUndefined();
    }
  });

  it('rejects an object with both a string d and a function sign (Req 2.8)', () => {
    const { signer, calls } = recordingSigner(a);
    expect(resolveSigningKey({ ...signer, d: a.privateJwk.d })).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it('rejects a Signer with an invalid publicJwk without calling sign (Req 2.9)', () => {
    const calls: unknown[] = [];
    const sign = (d: string): Promise<string> => {
      calls.push(d);
      return Promise.resolve('');
    };
    expect(resolveSigningKey({ publicJwk: { kty: 'EC' }, sign })).toBeUndefined();
    expect(resolveSigningKey({ publicJwk: null, sign })).toBeUndefined();
    expect(resolveSigningKey({ sign })).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it('classifies a valid Signer and copies only the public members', () => {
    const { signer } = recordingSigner(a);
    const resolved = resolveSigningKey(signer);
    expect(resolved?.kind).toBe('signer');
    if (resolved?.kind === 'signer') expect(resolved.publicJwk).toEqual(a.publicJwk);
  });

  it('classifies a valid PrivateJwk', () => {
    const resolved = resolveSigningKey(a.privateJwk);
    expect(resolved?.kind).toBe('private');
  });
});

describe('isCanonicalEs256Signature', () => {
  const canonical = base64url.encode(new Uint8Array(64).fill(7));

  it('accepts a 64-byte canonical signature', () => {
    expect(isCanonicalEs256Signature(canonical)).toBe(true);
  });

  it('rejects padded input', () => {
    expect(isCanonicalEs256Signature(`${canonical}==`)).toBe(false);
  });

  it('rejects DER-length signatures of 70 to 72 bytes', () => {
    for (const n of [70, 71, 72]) {
      expect(isCanonicalEs256Signature(base64url.encode(new Uint8Array(n).fill(3)))).toBe(false);
    }
  });

  it('rejects non-canonical trailing bits', () => {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = canonical.charAt(canonical.length - 1);
    const tweaked = canonical.slice(0, -1) + alphabet.charAt(alphabet.indexOf(last) + 1);
    expect(tweaked).not.toBe(canonical);
    expect(isCanonicalEs256Signature(tweaked)).toBe(false);
  });

  it('rejects the empty string and non-strings', () => {
    expect(isCanonicalEs256Signature('')).toBe(false);
    expect(isCanonicalEs256Signature(undefined)).toBe(false);
    expect(isCanonicalEs256Signature(new Uint8Array(64))).toBe(false);
  });
});

describe('signWith (Signer)', () => {
  function resolved(signer: unknown): Parameters<typeof signWith>[0] {
    const r = resolveSigningKey(signer);
    if (r === undefined) throw new Error('test setup: signer not resolved');
    return r;
  }

  it('returns a verifying signature and calls sign once with one argument', async () => {
    const { signer, calls } = recordingSigner(a);
    const sig = await signWith(resolved(signer))(DATA);
    expect(await verifyEs256(DATA, sig, a.publicJwk)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual([DATA]);
  });

  it('turns a synchronous throw into SignerFault', async () => {
    const signer = {
      publicJwk: a.publicJwk,
      sign: (): Promise<string> => {
        throw new Error('boom');
      },
    };
    await expect(signWith(resolved(signer))(DATA)).rejects.toBeInstanceOf(SignerFault);
  });

  it('turns a rejection into SignerFault', async () => {
    const signer = { publicJwk: a.publicJwk, sign: () => Promise.reject(new Error('no')) };
    await expect(signWith(resolved(signer))(DATA)).rejects.toBeInstanceOf(SignerFault);
  });

  it('rejects a signature made with a key other than publicJwk', async () => {
    const { signer, calls } = recordingSigner(a, b);
    await expect(signWith(resolved(signer))(DATA)).rejects.toBeInstanceOf(SignerFault);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(1);
  });
});
