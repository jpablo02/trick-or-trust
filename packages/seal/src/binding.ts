import { didToJwk, isPublicJwk, jwkToDid } from './did.js';
import { guard } from './guard.js';
import { firstFailure } from './precedence.js';
import { fail } from './reasons.js';
import { isRevoked } from './revocation.js';
import { issueCredential, verifyToken } from './sdjwt.js';
import type {
  BindingClaims,
  Clock,
  Did,
  FailureReason,
  Instant,
  PrivateJwk,
  Result,
  RevocationList,
} from './types.js';
import { isInstant } from './validate.js';

export const BINDING_VCT = 'urn:trickortrust:binding:1';

/** Maximum binding lifetime: 30 days. */
export const MAX_BINDING_MS = 2_592_000_000;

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

// ---- issue ----

export interface IssueBindingArgs {
  ownerKey: PrivateJwk;
  agentDid: string;
  expiresAt: Instant;
}

async function issue(
  args: IssueBindingArgs,
  ctx: ClockCtx,
): Promise<Result<{ credential: string; id: string }>> {
  if (!isRecord(args) || !hasClock(ctx)) return fail('invalid_input');
  const { ownerKey, agentDid, expiresAt } = args;
  if (!isInstant(expiresAt)) return fail('invalid_input');

  if (!isPrivateJwk(ownerKey)) return fail('invalid_did');
  const ownerDid = jwkToDid({ kty: ownerKey.kty, crv: ownerKey.crv, x: ownerKey.x, y: ownerKey.y });
  if (!ownerDid.ok) return fail('invalid_did');
  const agentJwk = didToJwk(agentDid);
  if (!agentJwk.ok) return fail('invalid_did');

  const now = ctx.clock();
  if (!isInstant(now)) return fail('invalid_input');
  if (expiresAt <= now || expiresAt - now > MAX_BINDING_MS) return fail('invalid_expiry');

  try {
    const issued = await issueCredential({
      issuerKey: ownerKey,
      vct: BINDING_VCT,
      iss: ownerDid.value,
      sub: agentDid,
      issuedAt: now,
      expiresAt,
      cnf: agentJwk.value,
    });
    return { ok: true, value: issued };
  } catch {
    return fail('invalid_did');
  }
}

export const issueBinding = guard(issue);

// ---- verify ----

export interface VerifyBindingArgs {
  credential: string;
  revocations: RevocationList | undefined;
}

type BindingOrder = Extract<
  FailureReason,
  'invalid_input' | 'invalid_signature' | 'expired' | 'revocation_unavailable' | 'revoked'
>;

const BINDING_ORDER: readonly BindingOrder[] = [
  'invalid_input',
  'invalid_signature',
  'expired',
  'revocation_unavailable',
  'revoked',
];

/** Reads the unverified payload of the issuer JWT. The caller still enforces the signature check. */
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

async function verify(args: VerifyBindingArgs, ctx: ClockCtx): Promise<Result<BindingClaims>> {
  const argsOk =
    isRecord(args) && typeof args.credential === 'string' && args.credential.length > 0 && hasClock(ctx);
  if (!argsOk) return fail('invalid_input');
  const { credential, revocations } = args;
  const now = ctx.clock();
  if (!isInstant(now)) return fail('invalid_input');

  // The key comes from the issuer Did_Jwk itself; trust in the owner is established by the chain.
  const outcome = await verifyToken({
    token: credential,
    resolveIssuerKey: (iss) => {
      const key = didToJwk(iss);
      return key.ok ? key.value : undefined;
    },
    now,
  });
  const claims = outcome.ok ? outcome.value.claims : readPayload(credential);

  let parsedOk = claims !== undefined && claims['vct'] === BINDING_VCT;
  let signatureOk = true;
  let expiredKind = false;
  if (!outcome.ok) {
    if (outcome.kind === 'signature') signatureOk = false;
    else if (outcome.kind === 'expired') expiredKind = true;
    else parsedOk = false;
  }
  const iss = claims?.['iss'];
  const sub = claims?.['sub'];
  const jti = claims?.['jti'];
  const exp = claims?.['exp'];
  const iat = claims?.['iat'];
  const cnf = claims?.['cnf'];
  const cnfJwk = isRecord(cnf) ? cnf['jwk'] : undefined;
  parsedOk =
    parsedOk &&
    typeof iss === 'string' &&
    typeof sub === 'string' &&
    typeof jti === 'string' &&
    typeof exp === 'number' &&
    typeof iat === 'number' &&
    isPublicJwk(cnfJwk);

  const listReadable = isReadableList(revocations);
  const reason = firstFailure<BindingOrder>(
    {
      invalid_input: parsedOk,
      invalid_signature: signatureOk,
      expired: !expiredKind && outcome.ok,
      revocation_unavailable: listReadable,
      revoked: () => !(listReadable && isRevoked(revocations, jti as string)),
    },
    BINDING_ORDER,
  );
  if (reason !== undefined) return fail(reason);
  if (!outcome.ok || !isPublicJwk(cnfJwk)) return fail('verification_error');

  return {
    ok: true,
    value: {
      id: jti as string,
      iss: iss as string,
      sub: sub as Did,
      exp: exp as number,
      iat: iat as number,
      cnf: { jwk: cnfJwk },
    },
  };
}

export const verifyBinding = guard(verify);
