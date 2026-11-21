// Shared types for the Seal. All other modules import their types from here.

// ---- primitives ----
/** Epoch milliseconds, integer. */
export type Instant = number;
/** Epoch seconds, integer (JWT NumericDate). */
export type Seconds = number;
export type Did = `did:jwk:${string}`;

export interface PublicJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
  kid?: string;
  alg?: 'ES256';
  use?: 'sig';
}

export interface PrivateJwk extends PublicJwk {
  d: string;
}

/** Signs with a key the Seal never sees (e.g. a non-extractable WebCrypto key). */
export interface Signer {
  /** Public key that must verify every signature `sign` returns. */
  readonly publicJwk: PublicJwk;
  /**
   * `data` is the JWS signing input: base64url(protected header) + "." + base64url(payload).
   * Resolve to the unpadded base64url ES256 signature (IEEE P1363 r||s, 64 bytes).
   */
  readonly sign: (data: string) => Promise<string>;
}

/** Key accepted by the Seal signing functions: an exportable private JWK or a Signer. */
export type SigningKey = PrivateJwk | Signer;

// ---- injected dependencies ----
export type Clock = () => Instant;

export interface NonceStore {
  /**
   * Atomically records the nonce. Resolves 'consumed' if new and 'already_used' if present.
   * Rejects if the store is unavailable.
   */
  consume(nonce: string): Promise<'consumed' | 'already_used'>;
}

/** Immutable list of revoked credential ids, sorted ascending and unique. */
export interface RevocationList {
  readonly ids: readonly string[];
}

export interface SealContext {
  clock: Clock;
  nonceStore: NonceStore;
}

// ---- failure model ----
export const FAILURE_REASONS = [
  'invalid_input',
  'invalid_did',
  'invalid_jwk',
  'invalid_expiry',
  'invalid_limits',
  'invalid_signature',
  'untrusted_issuer',
  'expired',
  'revoked',
  'revocation_unavailable',
  'store_unavailable',
  'nonce_mismatch',
  'challenge_mismatch',
  'nonce_reused',
  'key_binding_missing',
  'key_binding_mismatch',
  'audience_mismatch',
  'claim_not_found',
  'chain_broken',
  'action_not_allowed',
  'counterparty_not_allowed',
  'duration_exceeded',
  'outside_date_range',
  'invalid_revocation_list',
  'invalid_identifier',
  'verification_error',
] as const;

export type FailureReason = (typeof FAILURE_REASONS)[number];

export type Failure = { readonly ok: false; readonly reason: FailureReason };
export type Success<T> = { readonly ok: true; readonly value: T };
export type Result<T> = Success<T> | Failure;
export type VerificationResult<T> = Result<T>;

// ---- mandate limits and actions ----
export interface MandateLimits {
  /** 1..256 chars */
  action: string;
  /** 1..256 chars */
  counterparty: string;
  /** Integer 1..1440 */
  maxDurationMinutes: number;
  notBefore: Instant;
  notAfter: Instant;
}

export interface ActionRequest {
  action: string;
  counterparty: string;
  start: Instant;
  durationMinutes: number;
}

// ---- challenges ----
export interface Challenge {
  nonce: string;
  audience: string;
  purpose: string;
  expiresAt: Instant;
}

export interface ChallengeResponse {
  jws: string;
}

// ---- credential claims ----
export type CredentialKind = 'person' | 'binding' | 'mandate';

/** Common JWT claims after verification. */
export interface CredentialClaims {
  id: string;
  iss: string;
  sub: Did;
  exp: Seconds;
  iat: Seconds;
  cnf?: { jwk: PublicJwk };
}

export interface BindingClaims extends CredentialClaims {
  cnf: { jwk: PublicJwk };
}

export interface MandateClaims extends BindingClaims {
  limits: MandateLimits;
}

// ---- chain ----
export interface ChainSuccess {
  ownerClaims: Record<string, unknown>;
  limits: MandateLimits;
}

export type ChainResult = Result<ChainSuccess>;
