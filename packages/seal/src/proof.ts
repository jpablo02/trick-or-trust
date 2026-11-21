import { jwkToDid } from './did.js';
import { guard } from './guard.js';
import { signJws } from './jws.js';
import { fail } from './reasons.js';
import { publicPartOf, resolveSigningKey } from './signer.js';
import type { Clock, Result, SigningKey } from './types.js';
import { isBoundedString, isInstant } from './validate.js';

export const PROOF_JWT_TYP = 'openid4vci-proof+jwt';

export interface SignProofArgs {
  signer: SigningKey;
  audience: string;
  nonce: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Signs an OID4VCI proof JWT: header { typ, kid, alg: ES256 }, payload { aud, nonce, iat }.
 * Argument and clock checks run before the key is resolved, so `sign` is never called on bad input.
 */
export const signProofJwt: (
  args: SignProofArgs,
  ctx: { clock: Clock },
) => Promise<Result<{ jwt: string }>> = guard(async (args, ctx) => {
  if (!isRecord(args) || !isRecord(ctx) || typeof ctx.clock !== 'function') {
    return fail('invalid_input');
  }
  const { audience, nonce } = args;
  if (!isBoundedString(audience, 1, 256) || !isBoundedString(nonce, 1, 256)) {
    return fail('invalid_input');
  }
  const now = ctx.clock();
  if (!isInstant(now)) return fail('invalid_input');

  const key = resolveSigningKey(args.signer);
  if (key === undefined) return fail('invalid_jwk');
  const kid = jwkToDid(publicPartOf(key));
  if (!kid.ok) return fail('invalid_jwk');

  const payload = new TextEncoder().encode(
    JSON.stringify({ aud: audience, nonce, iat: Math.floor(now / 1000) }),
  );
  const signed = await signJws(args.signer, payload, { typ: PROOF_JWT_TYP, kid: kid.value });
  if (!signed.ok) return signed;
  return { ok: true, value: { jwt: signed.value } };
});
