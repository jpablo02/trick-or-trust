// Feature: doctor-command, Property 8: P-256 private JWK validation
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parseP256PrivateJwk } from './formats.js';
import { privateJwkArb } from './testing/secrets.js';

type Jwk = Record<string, unknown>;

const mutationArb = fc.oneof(
  fc.constantFrom('kty', 'crv').chain((k) => fc.constant({ kind: 'member' as const, k })),
  fc.constantFrom('x', 'y', 'd').map((k) => ({ kind: 'remove' as const, k })),
  fc.tuple(fc.constantFrom('x', 'y', 'd'), fc.boolean()).map(([k, grow]) => ({ kind: 'length' as const, k, grow })),
  fc
    .tuple(fc.constantFrom('x', 'y', 'd'), fc.nat(41), fc.constantFrom('+', '/', '=', ' ', '.', '*'))
    .map(([k, at, ch]) => ({ kind: 'char' as const, k, at, ch })),
  fc.string().map((s) => ({ kind: 'text' as const, s: `{${s}` })),
);

describe('Property 8: P-256 private JWK validation', () => {
  it('accepts generated private JWKs and rejects every mutation', () => {
    fc.assert(
      fc.property(privateJwkArb, mutationArb, (jwk, m) => {
        const base = jwk as Jwk;
        const ok = parseP256PrivateJwk(JSON.stringify(base));
        expect(ok.ok).toBe(true);
        if (ok.ok) expect(ok.publicPart).toEqual({ kty: 'EC', crv: 'P-256', x: base.x, y: base.y });

        let text: string;
        if (m.kind === 'text') {
          text = m.s;
        } else {
          const copy: Jwk = { ...base };
          if (m.kind === 'member') copy[m.k] = `${String(copy[m.k])}X`;
          else if (m.kind === 'remove') delete copy[m.k];
          else if (m.kind === 'length') {
            const v = String(copy[m.k]);
            copy[m.k] = m.grow ? `${v}A` : v.slice(0, -1);
          } else {
            const v = String(copy[m.k]);
            copy[m.k] = v.slice(0, m.at) + m.ch + v.slice(m.at + 1);
          }
          text = JSON.stringify(copy);
        }
        expect(parseP256PrivateJwk(text).ok).toBe(false);
      }),
      { numRuns: 200 },
    );
  });
});
