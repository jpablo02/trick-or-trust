import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { signProofJwt } from './proof.js';
import type { SigningKey } from './types.js';

const ctx = { clock: () => 1_700_000_000_000 };
const call = signProofJwt as unknown as (args: unknown, ctx: unknown) => Promise<{ ok: boolean; reason?: string }>;

describe('signProofJwt input handling', () => {
  it('returns invalid_input for null args without throwing', async () => {
    const result = await call(null, ctx);
    expect(result).toMatchObject({ ok: false, reason: 'invalid_input' });
  });

  it('returns invalid_input for a bad context', async () => {
    const result = await call({ signer: {}, audience: 'a', nonce: 'n' }, null);
    expect(result).toMatchObject({ ok: false, reason: 'invalid_input' });
  });

  it('returns invalid_jwk for an unusable signing key', async () => {
    const result = await signProofJwt(
      { signer: { kty: 'EC' } as unknown as SigningKey, audience: 'https://issuer.example', nonce: 'n-1' },
      ctx,
    );
    expect(result).toMatchObject({ ok: false, reason: 'invalid_jwk' });
  });

  it('returns invalid_jwk when the signer is not an object', async () => {
    const result = await signProofJwt(
      { signer: null as unknown as SigningKey, audience: 'https://issuer.example', nonce: 'n-1' },
      ctx,
    );
    expect(result).toMatchObject({ ok: false, reason: 'invalid_jwk' });
  });
});

describe('proof.ts purity', () => {
  const source = readFileSync(new URL('./proof.ts', import.meta.url), 'utf8');
  const specifiers = [...source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1] as string);

  it('has no node:* imports', () => {
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.filter((s) => s.startsWith('node:'))).toEqual([]);
  });

  it('has no network imports or calls', () => {
    expect(specifiers.filter((s) => /^(https?|net|tls|dns|undici|axios|node-fetch)\b/.test(s))).toEqual([]);
    expect(source).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket/);
  });
});
