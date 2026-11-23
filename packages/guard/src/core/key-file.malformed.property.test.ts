import { generateKeyPairSync } from 'node:crypto';
import { jwkToDid, type PublicJwk } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseKeyFile, printKeyFileV2 } from './key-file.js';

// Feature: agent-key-store-protection, Property 2: Malformed key files are rejected
// **Validates: Requirements 6.4, 6.5**

function p256(): PublicJwk {
  const { x, y } = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
  return { kty: 'EC', crv: 'P-256', x: x as string, y: y as string };
}

function didOf(jwk: PublicJwk): string {
  const r = jwkToDid(jwk);
  if (!r.ok) throw new Error('did');
  return r.value;
}

const keys = Array.from({ length: 4 }, p256);
const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' }).publicKey.export({ format: 'jwk' });
const okp = generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' });
const foreignJwks: readonly Record<string, unknown>[] = [
  { kty: 'EC', crv: 'P-384', x: p384.x, y: p384.y },
  { kty: 'OKP', crv: 'Ed25519', x: okp.x },
  { kty: 'EC', crv: 'secp256k1', x: keys[0]!.x, y: keys[0]!.y },
];

const validFile = fc.integer({ min: 0, max: keys.length - 1 }).chain((i) =>
  fc.base64String({ minLength: 4, maxLength: 64 }).map((b) => {
    const blob = Buffer.from(b, 'base64').toString('base64') || 'AQIDBA==';
    const publicJwk = keys[i]!;
    return JSON.parse(
      printKeyFileV2({ v: 2, protection: 'dpapi', did: didOf(publicJwk) as never, publicJwk, blob }),
    ) as Record<string, unknown>;
  }),
);

const mutation = (file: Record<string, unknown>): fc.Arbitrary<Record<string, unknown>> =>
  fc.oneof(
    fc
      .oneof(fc.integer().filter((n) => n !== 2), fc.string(), fc.constant(null))
      .map((v) => ({ ...file, v })),
    fc
      .oneof(fc.string().filter((s) => s !== 'dpapi'), fc.integer(), fc.constant(null))
      .map((protection) => ({ ...file, protection })),
    fc.constantFrom('v', 'protection', 'did', 'publicJwk', 'blob').map((k) => {
      const { [k]: _removed, ...rest } = file;
      return rest;
    }),
    fc.constantFrom(...foreignJwks).map((publicJwk) => ({ ...file, publicJwk })),
    fc
      .oneof(
        fc.string().map((s) => `did:jwk:${s}`),
        fc.constantFrom(...keys).map(didOf),
        fc.string(),
      )
      .filter((d) => d !== file['did'])
      .map((did) => ({ ...file, did })),
  );

describe('key file mutations (property)', () => {
  it('Property 2: any mutation of a valid V2 file parses as malformed', () => {
    fc.assert(
      fc.property(
        validFile.chain((f) => mutation(f).map((m) => ({ f, m }))),
        ({ f, m }) => {
          expect(parseKeyFile(JSON.stringify(f)).ok).toBe(true);
          expect(parseKeyFile(JSON.stringify(m))).toEqual({ ok: false, reason: 'malformed' });
        },
      ),
      { numRuns: 200 },
    );
  });
});
