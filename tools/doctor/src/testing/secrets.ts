// Test-only builders for secret-shaped values. Every value is assembled at run
// time from parts that match no detector on their own, so no source file under
// tools/doctor contains a Secret_Literal.
import { webcrypto, type JsonWebKey } from 'node:crypto';
import fc from 'fast-check';

const DIGITS = '0123456789';
const HEX = '0123456789abcdef';
const TOKEN_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

/** Small deterministic generator (mulberry32) so builders are pure in `seed`. */
function rng(seed: number): () => number {
  let a = (Math.trunc(seed) ^ 0x9e3779b9) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(next: () => number, pool: string, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += pool[Math.floor(next() * pool.length)];
  return out;
}

/** Bot id (8 to 10 digits) + ':' + 35 token characters. */
export function fakeTelegramToken(seed: number): string {
  const next = rng(seed);
  const idLength = 8 + Math.floor(next() * 3);
  const id = String(1 + Math.floor(next() * 9)) + pick(next, DIGITS, idLength - 1);
  const tail = pick(next, TOKEN_CHARS, 35);
  return [id, tail].join(':');
}

/** 40 lowercase hex characters (a bare value; it matches no detector without context). */
export function fakeGithubSecret(seed: number): string {
  const next = rng(seed);
  return pick(next, HEX, 20) + pick(next, HEX, 20);
}

/** `client_secret=<40 hex>` assignment line, the context form the scanner detects. */
export function fakeGithubSecretAssignment(seed: number): string {
  return ['client', 'secret'].join('_') + '=' + fakeGithubSecret(seed);
}

const POOL_SIZE = 8;
const keyPool: readonly JsonWebKey[] = await Promise.all(
  Array.from({ length: POOL_SIZE }, async () => {
    const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    return (await webcrypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
  }),
);

/** A real P-256 private JWK (generated with WebCrypto); the same seed returns the same key within a run. */
export function fakePrivateJwk(seed: number): JsonWebKey {
  const index = Math.abs(Math.trunc(seed)) % POOL_SIZE;
  return { ...(keyPool[index] as JsonWebKey) };
}

/** The JWK serialized as JSON text. */
export function fakePrivateJwkText(seed: number): string {
  return JSON.stringify(fakePrivateJwk(seed));
}

const seedArb = fc.integer({ min: 0, max: 0x7fffffff });

export const telegramTokenArb: fc.Arbitrary<string> = seedArb.map(fakeTelegramToken);
export const githubSecretArb: fc.Arbitrary<string> = seedArb.map(fakeGithubSecret);
export const githubSecretAssignmentArb: fc.Arbitrary<string> = seedArb.map(fakeGithubSecretAssignment);
export const privateJwkArb: fc.Arbitrary<JsonWebKey> = seedArb.map(fakePrivateJwk);
export const privateJwkTextArb: fc.Arbitrary<string> = seedArb.map(fakePrivateJwkText);
