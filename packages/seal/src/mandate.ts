import { didToJwk, isPublicJwk, jwkToDid } from './did.js';
import { guard } from './guard.js';
import { hasPaymentOnlyField, validateMandateLimits } from './payment.js';
import { firstFailure } from './precedence.js';
import { decodeJwtSegment } from './platform.js';
import { fail } from './reasons.js';
import { isRevoked } from './revocation.js';
import { issueCredential, verifyToken } from './sdjwt.js';
import { publicPartOf, resolveSigningKey, signingFailure } from './signer.js';
import type {
  Clock,
  Did,
  FailureReason,
  Instant,
  MandateClaims,
  MandateLimits,
  PublicJwk,
  Result,
  RevocationList,
  SigningKey,
} from './types.js';
import { PAYMENT_ACTION } from './types.js';
import { isInstant } from './validate.js';

export const MANDATE_VCT = 'urn:trickortrust:mandate:1';

type ClockCtx = { clock: Clock };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasClock(ctx: unknown): ctx is ClockCtx {
  return isRecord(ctx) && typeof ctx['clock'] === 'function';
}

function isReadableList(list: unknown): list is RevocationList {
  return isRecord(list) && Array.isArray(list['ids']) && list['ids'].every((id) => typeof id === 'string');
}

/**
 * Reads the limits claim of a mandate. Payment limits (action PAYMENT_ACTION) must be fully valid and
 * are returned as an allow-list copy. Other limits only need the right types (as before) and no payment field.
 */
function parseLimitsClaim(value: unknown): MandateLimits | undefined {
  if (!isRecord(value)) return undefined;
  if (value['action'] === PAYMENT_ACTION) {
    const valid = validateMandateLimits(value);
    return valid.ok ? valid.value : undefined;
  }
  if (
    typeof value['action'] === 'string' &&
    typeof value['counterparty'] === 'string' &&
    typeof value['maxDurationMinutes'] === 'number' &&
    isInstant(value['notBefore']) &&
    isInstant(value['notAfter']) &&
    !hasPaymentOnlyField(value)
  ) {
    return value as unknown as MandateLimits;
  }
  return undefined;
}
// ---- issue ----

export interface IssueMandateArgs {
  ownerKey: SigningKey;
  agentDid: string;
  limits: MandateLimits;
  expiresAt: Instant;
}

async function issueMandateImpl(
  args: IssueMandateArgs,
  ctx: ClockCtx,
): Promise<Result<{ credential: string; id: string }>> {
  if (!isRecord(args) || !hasClock(ctx)) return fail('invalid_input');
  const { ownerKey, agentDid, limits, expiresAt } = args;
  const key = resolveSigningKey(ownerKey);
  if (key === undefined) return fail('invalid_input');

  const agentKey = didToJwk(agentDid);
  if (!agentKey.ok) return fail('invalid_did');

  const validLimits = validateMandateLimits(limits);
  if (!validLimits.ok || !isInstant(expiresAt)) return fail('invalid_limits');
  // The validated copy holds an explicit allow-list of fields per kind, so unknown fields are never signed.
  const recorded = validLimits.value;
  const now = ctx.clock();
  if (!isInstant(now)) return fail('invalid_input');
  if (expiresAt <= now || expiresAt > recorded.notAfter) return fail('invalid_limits');

  const ownerDid = jwkToDid(publicPartOf(key));
  if (!ownerDid.ok) return fail('invalid_input');

  try {
    const issued = await issueCredential({
      issuerKey: key,
      vct: MANDATE_VCT,
      iss: ownerDid.value,
      sub: agentDid,
      issuedAt: now,
      expiresAt,
      cnf: agentKey.value,
      claims: { limits: recorded },
    });
    return { ok: true, value: issued };
  } catch (e) {
    return signingFailure(e, 'invalid_input', key);
  }
}

export const issueMandate = guard(issueMandateImpl);

// ---- verify ----

export interface VerifyMandateArgs {
  credential: string;
  revocations: RevocationList | undefined;
}

type MandateOrder = Extract<
  FailureReason,
  'invalid_input' | 'invalid_signature' | 'expired' | 'revocation_unavailable' | 'revoked'
>;

const MANDATE_ORDER: readonly MandateOrder[] = [
  'invalid_input',
  'invalid_signature',
  'expired',
  'revocation_unavailable',
  'revoked',
];

/** Reads the unverified payload of the issuer JWT. Only used to classify failures. */
function readPayload(token: string): Record<string, unknown> | undefined {
  try {
    const segment = token.split('~')[0]?.split('.')[1];
    if (segment === undefined) return undefined;
    return decodeJwtSegment(segment);
  } catch {
    return undefined;
  }
}

async function verifyMandateImpl(args: VerifyMandateArgs, ctx: ClockCtx): Promise<Result<MandateClaims>> {
  const argsOk =
    isRecord(args) && typeof args.credential === 'string' && args.credential.length > 0 && hasClock(ctx);
  if (!argsOk) return fail('invalid_input');
  const { credential, revocations } = args;
  const now = ctx.clock();
  if (!isInstant(now)) return fail('invalid_input');

  // The owner key is the one encoded in the issuer Did_Jwk. Trust in the owner comes from the chain.
  const outcome = await verifyToken({
    token: credential,
    resolveIssuerKey: (iss) => {
      if (iss === undefined) return undefined;
      const key = didToJwk(iss);
      return key.ok ? key.value : undefined;
    },
    now,
  });
  const payload = readPayload(credential);

  let parsedOk = payload !== undefined && payload['vct'] === MANDATE_VCT;
  let signatureOk = true;
  let expiredKind = false;
  if (!outcome.ok) {
    if (outcome.kind === 'signature') signatureOk = false;
    else if (outcome.kind === 'expired') expiredKind = true;
    else parsedOk = false;
  }
  const claims = outcome.ok ? outcome.value.claims : payload;
  const iss = claims?.['iss'];
  const sub = claims?.['sub'];
  const jti = claims?.['jti'];
  const exp = claims?.['exp'];
  const iat = claims?.['iat'];
  const limits = parseLimitsClaim(claims?.['limits']);
  const cnf = claims?.['cnf'];
  const cnfJwk = isRecord(cnf) ? cnf['jwk'] : undefined;
  parsedOk =
    parsedOk &&
    typeof iss === 'string' &&
    typeof sub === 'string' &&
    typeof jti === 'string' &&
    typeof exp === 'number' &&
    typeof iat === 'number' &&
    limits !== undefined &&
    isPublicJwk(cnfJwk);

  const notAfterPassed = limits !== undefined && now >= limits.notAfter;
  const listReadable = isReadableList(revocations);
  const reason = firstFailure<MandateOrder>(
    {
      invalid_input: parsedOk,
      invalid_signature: signatureOk,
      expired: !expiredKind && !notAfterPassed && outcome.ok,
      revocation_unavailable: listReadable,
      revoked: () => !(listReadable && isRevoked(revocations, jti as string)),
    },
    MANDATE_ORDER,
  );
  if (reason !== undefined) return fail(reason);
  if (!outcome.ok) return fail('verification_error');

  return {
    ok: true,
    value: {
      id: jti as string,
      iss: iss as string,
      sub: sub as Did,
      exp: exp as number,
      iat: iat as number,
      cnf: { jwk: cnfJwk as PublicJwk },
      limits: limits as MandateLimits,
    },
  };
}

export const verifyMandate = guard(verifyMandateImpl);
