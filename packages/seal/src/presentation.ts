import { createHash } from 'node:crypto';
import { didToJwk, isPublicJwk } from './did.js';
import { guard } from './guard.js';
import { verifyJws } from './jws.js';
import { fail } from './reasons.js';
import { isRevoked } from './revocation.js';
import { presentCredential, verifyToken } from './sdjwt.js';
import type { Clock, Instant, NonceStore, PrivateJwk, Result, RevocationList } from './types.js';
import { isBoundedString, isInstant } from './validate.js';

const MAX_CLAIM_NAMES = 50;
/** KB-JWT `iat` may be at most 300 s in the past and 60 s in the future. */
const IAT_MAX_AGE_MS = 300_000;
const IAT_MAX_SKEW_MS = 60_000;
/** Claims that only exist for the SD-JWT mechanics and are never reported. */
const HIDDEN_CLAIMS: ReadonlySet<string> = new Set(['_sd', '_sd_alg']);

type ClockCtx = { clock: Clock };
type SealCtx = { clock: Clock; nonceStore: NonceStore };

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

function decodeJson(segment: string | undefined): Record<string, unknown> | undefined {
  if (segment === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

// ---- create ----

export interface CreatePresentationArgs {
  holderKey: PrivateJwk;
  credential: string;
  claims: readonly string[];
  nonce: string;
  audience: string;
}

async function createImpl(
  args: CreatePresentationArgs,
  ctx: ClockCtx,
): Promise<Result<{ presentation: string }>> {
  if (!isRecord(args) || !hasClock(ctx)) return fail('invalid_input');
  const { holderKey, credential, claims, nonce, audience } = args;
  if (!isPrivateJwk(holderKey)) return fail('invalid_input');
  if (typeof credential !== 'string' || credential.length === 0) return fail('invalid_input');
  if (!Array.isArray(claims) || claims.length > MAX_CLAIM_NAMES) return fail('invalid_input');
  if (!claims.every((name) => isBoundedString(name, 1, 256))) return fail('invalid_input');
  if (!isBoundedString(nonce, 1, 256) || !isBoundedString(audience, 1, 256)) return fail('invalid_input');
  const now = ctx.clock();
  if (!isInstant(now)) return fail('invalid_input');

  const out = await presentCredential({
    credential,
    disclose: [...new Set(claims)],
    keyBinding: { key: holderKey, nonce, audience, issuedAt: now },
  });
  if (!out.ok) return out;
  return { ok: true, value: { presentation: out.value } };
}

export const createPresentation = guard(createImpl);

// ---- verify ----

export interface VerifyPresentationArgs {
  presentation: string;
  expectedAudience: string;
  expectedNonce: string;
  revocations: RevocationList | undefined;
}

async function verifyImpl(
  args: VerifyPresentationArgs,
  ctx: SealCtx,
): Promise<Result<{ claims: Record<string, unknown> }>> {
  const argsOk =
    isRecord(args) &&
    typeof args.presentation === 'string' &&
    args.presentation.length > 0 &&
    isBoundedString(args.expectedAudience, 1, 256) &&
    isBoundedString(args.expectedNonce, 1, 256) &&
    hasClock(ctx) &&
    isRecord(ctx.nonceStore) &&
    typeof ctx.nonceStore['consume'] === 'function';
  if (!argsOk) return fail('invalid_input');
  const { presentation, expectedAudience, expectedNonce, revocations } = args;
  const now = ctx.clock();
  if (!isInstant(now)) return fail('invalid_input');

  // 1. KB-JWT present: a presentation ends with `~<kb-jwt>`; without key binding it ends with `~`.
  const lastTilde = presentation.lastIndexOf('~');
  if (lastTilde < 0) return fail('invalid_input');
  const kb = presentation.slice(lastTilde + 1);
  if (kb.length === 0) return fail('key_binding_missing');

  const issuerPayload = decodeJson(presentation.split('~')[0]?.split('.')[1]);
  if (issuerPayload === undefined) return fail('invalid_input');
  const cnf = issuerPayload['cnf'];
  const cnfJwk = isRecord(cnf) ? cnf['jwk'] : undefined;
  if (!isPublicJwk(cnfJwk)) return fail('key_binding_mismatch');

  // 2. KB-JWT signature against cnf.jwk, and sd_hash over the presented SD-JWT part.
  const kbVerified = await verifyJws(kb, cnfJwk);
  if (!kbVerified.ok) return fail('key_binding_mismatch');
  let kbPayload: Record<string, unknown> | undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(kbVerified.value.payload).toString('utf8'));
    kbPayload = isRecord(parsed) ? parsed : undefined;
  } catch {
    kbPayload = undefined;
  }
  if (kbPayload === undefined) return fail('key_binding_mismatch');
  const expectedHash = createHash('sha256').update(presentation.slice(0, lastTilde + 1)).digest('base64url');
  if (kbPayload['sd_hash'] !== expectedHash) return fail('key_binding_mismatch');
  const { aud, nonce, iat } = kbPayload;
  if (typeof aud !== 'string' || typeof nonce !== 'string' || typeof iat !== 'number') {
    return fail('key_binding_mismatch');
  }

  // 3. Audience, 4. nonce, 5. iat window.
  if (aud !== expectedAudience) return fail('audience_mismatch');
  if (nonce !== expectedNonce) return fail('nonce_mismatch');
  const kbIssuedAt: Instant = iat * 1000;
  if (kbIssuedAt < now - IAT_MAX_AGE_MS || kbIssuedAt > now + IAT_MAX_SKEW_MS) return fail('expired');

  // 6. Issuer signature, 7. expiry (both through the SD-JWT adapter).
  const outcome = await verifyToken({
    token: presentation,
    resolveIssuerKey: (iss) => {
      if (iss === undefined) return undefined;
      const key = didToJwk(iss);
      return key.ok ? key.value : undefined;
    },
    now,
    requireKeyBinding: true,
  });
  if (!outcome.ok) {
    switch (outcome.kind) {
      case 'signature':
        return fail('invalid_signature');
      case 'expired':
        return fail('expired');
      case 'kb_missing':
        return fail('key_binding_missing');
      case 'kb_invalid':
      case 'kb_time':
        return fail('key_binding_mismatch');
      default:
        return fail('invalid_input');
    }
  }

  // 8. Revocation.
  if (!isReadableList(revocations)) return fail('revocation_unavailable');
  const jti = outcome.value.claims['jti'];
  if (typeof jti === 'string' && isRevoked(revocations, jti)) return fail('revoked');

  // 9. Consume the nonce, always last.
  let consumed: 'consumed' | 'already_used';
  try {
    consumed = await ctx.nonceStore.consume(expectedNonce);
  } catch {
    return fail('store_unavailable');
  }
  if (consumed !== 'consumed') return fail('nonce_reused');

  const claims: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(outcome.value.claims)) {
    if (!HIDDEN_CLAIMS.has(key)) claims[key] = value;
  }
  return { ok: true, value: { claims } };
}

export const verifyPresentation = guard(verifyImpl);
