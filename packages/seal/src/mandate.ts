import { didToJwk, isPublicJwk, jwkToDid } from './did.js';
import { guard } from './guard.js';
import { firstFailure } from './precedence.js';
import { fail } from './reasons.js';
import { isRevoked } from './revocation.js';
import { issueCredential, verifyToken } from './sdjwt.js';
import type {
  Clock,
  Did,
  FailureReason,
  Instant,
  MandateClaims,
  MandateLimits,
  PrivateJwk,
  PublicJwk,
  Result,
  RevocationList,
} from './types.js';
import { isBoundedString, isInstant, isIntegerInRange } from './validate.js';

export const MANDATE_VCT = 'urn:trickortrust:mandate:1';

type ClockCtx = { clock: Clock };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPrivateJwk(value: unknown): value is PrivateJwk {
  if (!isRecord(value) || typeof value['d'] !== 'string' || value['d'].length === 0) return false;
  const { d: _d, ...publicPart } = value;
  return isPublicJwk(publicPart);
}

function hasClock(ctx: unknown): ctx is ClockCtx {
  return isRecord(ctx) && typeof ctx['clock'] === 'function';
}

function isReadableList(list: unknown): list is RevocationList {
  return isRecord(list) && Array.isArray(list['ids']) && list['ids'].every((id) => typeof id === 'string');
}

/** True if `value` has the shape of MandateLimits (no semantic checks beyond types). */
function isLimitsShape(value: unknown): value is MandateLimits {
  return (
    isRecord(value) &&
    typeof value['action'] === 'string' &&
    typeof value['counterparty'] === 'string' &&
    typeof value['maxDurationMinutes'] === 'number' &&
    isInstant(value['notBefore']) &&
    isInstant(value['notAfter'])
  );
}

/** True if limits satisfy requirements 5.3 to 5.5. */
function limitsAreValid(limits: unknown): limits is MandateLimits {
  return (
    isRecord(limits) &&
    isBoundedString(limits['action'], 1, 256) &&
    isBoundedString(limits['counterparty'], 1, 256) &&
    isIntegerInRange(limits['maxDurationMinutes'], 1, 1440) &&
    isInstant(limits['notBefore']) &&
    isInstant(limits['notAfter']) &&
    limits['notAfter'] > limits['notBefore']
  );
}

// ---- issue ----

export interface IssueMandateArgs {
  ownerKey: PrivateJwk;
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
  if (!isPrivateJwk(ownerKey)) return fail('invalid_input');

  const agentKey = didToJwk(agentDid);
  if (!agentKey.ok) return fail('invalid_did');

  if (!limitsAreValid(limits) || !isInstant(expiresAt)) return fail('invalid_limits');
  const now = ctx.clock();
  if (!isInstant(now)) return fail('invalid_input');
  if (expiresAt <= now || expiresAt > limits.notAfter) return fail('invalid_limits');

  const ownerDid = jwkToDid({ kty: ownerKey.kty, crv: ownerKey.crv, x: ownerKey.x, y: ownerKey.y });
  if (!ownerDid.ok) return fail('invalid_input');

  const recorded: MandateLimits = {
    action: limits.action,
    counterparty: limits.counterparty,
    maxDurationMinutes: limits.maxDurationMinutes,
    notBefore: limits.notBefore,
    notAfter: limits.notAfter,
  };

  try {
    const issued = await issueCredential({
      issuerKey: ownerKey,
      vct: MANDATE_VCT,
      iss: ownerDid.value,
      sub: agentDid,
      issuedAt: now,
      expiresAt,
      cnf: agentKey.value,
      claims: { limits: recorded },
    });
    return { ok: true, value: issued };
  } catch {
    return fail('invalid_input');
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
    const parsed: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    return isRecord(parsed) ? parsed : undefined;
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
  const limits = claims?.['limits'];
  const cnf = claims?.['cnf'];
  const cnfJwk = isRecord(cnf) ? cnf['jwk'] : undefined;
  parsedOk =
    parsedOk &&
    typeof iss === 'string' &&
    typeof sub === 'string' &&
    typeof jti === 'string' &&
    typeof exp === 'number' &&
    typeof iat === 'number' &&
    isLimitsShape(limits) &&
    isPublicJwk(cnfJwk);

  const notAfterPassed = isLimitsShape(limits) && now >= limits.notAfter;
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
