import { didToJwk, isPublicJwk, jwkToDid } from './did.js';
import { guard } from './guard.js';
import { firstFailure } from './precedence.js';
import { fail } from './reasons.js';
import { isRevoked } from './revocation.js';
import { issueCredential, presentCredential, verifyToken } from './sdjwt.js';
import type {
  Clock,
  CredentialClaims,
  Did,
  FailureReason,
  Instant,
  PrivateJwk,
  PublicJwk,
  Result,
  RevocationList,
} from './types.js';
import { isBoundedString, isInstant } from './validate.js';

export const PERSON_VCT = 'urn:trickortrust:person:1';

/** Claims that are part of the credential envelope and never reported as disclosed claims. */
const ENVELOPE_CLAIMS: ReadonlySet<string> = new Set([
  'iss', 'sub', 'jti', 'iat', 'exp', 'nbf', 'vct', 'cnf', '_sd', '_sd_alg',
]);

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

/** True if `list` is a structurally valid revocation list. */
function isReadableList(list: unknown): list is RevocationList {
  return isRecord(list) && Array.isArray(list['ids']) && list['ids'].every((id) => typeof id === 'string');
}

// ---- issue ----

export interface IssuePersonArgs {
  registryKey: PrivateJwk;
  ownerDid: string;
  claims: { name: string } & Record<string, unknown>;
  expiresAt: Instant;
  /** Issuer id written to `iss`. Defaults to the Did_Jwk of the Registry key. */
  registryIssuer?: string;
}

async function issuePerson(
  args: IssuePersonArgs,
  ctx: ClockCtx,
): Promise<Result<{ credential: string; id: string }>> {
  if (!isRecord(args) || !hasClock(ctx)) return fail('invalid_input');
  const { registryKey, ownerDid, claims, expiresAt, registryIssuer } = args;
  if (!isPrivateJwk(registryKey)) return fail('invalid_input');
  if (!didToJwk(ownerDid).ok) return fail('invalid_input');
  if (!isRecord(claims) || !isBoundedString(claims['name'], 1, 256)) return fail('invalid_input');
  if (!isInstant(expiresAt)) return fail('invalid_input');
  if (registryIssuer !== undefined && !isBoundedString(registryIssuer)) return fail('invalid_input');

  let issuer: string;
  if (registryIssuer !== undefined) {
    issuer = registryIssuer;
  } else {
    const did = jwkToDid({ kty: registryKey.kty, crv: registryKey.crv, x: registryKey.x, y: registryKey.y });
    if (!did.ok) return fail('invalid_input');
    issuer = did.value;
  }

  const now = ctx.clock();
  if (!isInstant(now)) return fail('invalid_input');
  if (expiresAt <= now) return fail('invalid_expiry');

  try {
    const issued = await issueCredential({
      issuerKey: registryKey,
      vct: PERSON_VCT,
      iss: issuer,
      sub: ownerDid,
      issuedAt: now,
      expiresAt,
      claims,
      disclosable: Object.keys(claims),
    });
    return { ok: true, value: issued };
  } catch {
    // An unusable signing key is the only expected cause.
    return fail('invalid_input');
  }
}

export const issuePersonCredential = guard(issuePerson);

// ---- present ----

async function createPresentation(args: { credential: string }): Promise<Result<{ presentation: string }>> {
  if (!isRecord(args) || typeof args.credential !== 'string' || args.credential.length === 0) {
    return fail('invalid_input');
  }
  // Disclosing `name` fails with claim_not_found when the credential has no name claim.
  const out = await presentCredential({ credential: args.credential, disclose: ['name'] });
  if (!out.ok) return fail('invalid_input');
  return { ok: true, value: { presentation: out.value } };
}

export const createPersonPresentation = guard(createPresentation);

// ---- verify ----

export interface VerifyPersonArgs {
  presentation: string;
  registryKey: PublicJwk;
  registryIssuer: string;
  revocations: RevocationList | undefined;
}

type PersonOrder = Extract<
  FailureReason,
  'invalid_input' | 'invalid_signature' | 'untrusted_issuer' | 'expired' | 'revocation_unavailable' | 'revoked'
>;

const PERSON_ORDER: readonly PersonOrder[] = [
  'invalid_input',
  'invalid_signature',
  'untrusted_issuer',
  'expired',
  'revocation_unavailable',
  'revoked',
];

/** Reads the unverified payload of the issuer JWT. Only used after the signature was checked. */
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

async function verifyPerson(
  args: VerifyPersonArgs,
  ctx: ClockCtx,
): Promise<Result<{ claims: CredentialClaims; disclosed: Record<string, unknown> }>> {
  const argsOk =
    isRecord(args) &&
    typeof args.presentation === 'string' &&
    args.presentation.length > 0 &&
    isPublicJwk(args.registryKey) &&
    isBoundedString(args.registryIssuer) &&
    hasClock(ctx);
  if (!argsOk) return fail('invalid_input');
  const { presentation, registryKey, registryIssuer, revocations } = args;
  const now = ctx.clock();
  if (!isInstant(now)) return fail('invalid_input');

  // The trusted key is the only key that can verify; the issuer id is compared afterwards.
  const outcome = await verifyToken({ token: presentation, resolveIssuerKey: () => registryKey, now });
  const payload = readPayload(presentation);

  let parsedOk = payload !== undefined && payload['vct'] === PERSON_VCT;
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
  parsedOk =
    parsedOk &&
    typeof iss === 'string' &&
    typeof sub === 'string' &&
    typeof jti === 'string' &&
    typeof exp === 'number' &&
    typeof iat === 'number';

  const listReadable = isReadableList(revocations);
  const reason = firstFailure<PersonOrder>(
    {
      invalid_input: parsedOk,
      invalid_signature: signatureOk,
      untrusted_issuer: iss === registryIssuer,
      expired: !expiredKind && outcome.ok,
      revocation_unavailable: listReadable,
      revoked: () => !(listReadable && isRevoked(revocations, jti as string)),
    },
    PERSON_ORDER,
  );
  if (reason !== undefined) return fail(reason);
  if (!outcome.ok) return fail('verification_error');

  const disclosed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(outcome.value.claims)) {
    if (!ENVELOPE_CLAIMS.has(key)) disclosed[key] = value;
  }
  return {
    ok: true,
    value: {
      claims: {
        id: jti as string,
        iss: iss as string,
        sub: sub as Did,
        exp: exp as number,
        iat: iat as number,
      },
      disclosed,
    },
  };
}

export const verifyPersonPresentation = guard(verifyPerson);
