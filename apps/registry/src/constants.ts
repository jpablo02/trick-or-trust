/** Lifetime of a Pre_Authorized_Code (5 minutes). */
export const PRE_AUTH_TTL_MS = 300_000;
/** Lifetime of an Access_Token (5 minutes). */
export const ACCESS_TTL_MS = 300_000;
/** Lifetime of a C_Nonce from any source (5 minutes). */
export const NONCE_TTL_MS = 300_000;
/** Lifetime of an OAuth state (10 minutes). */
export const STATE_TTL_MS = 600_000;
/** Lifetime of a browser session (15 minutes). */
export const SESSION_TTL_MS = 900_000;
/** Lifetime of an issued Person_Credential (365 days). */
export const CREDENTIAL_TTL_MS = 365 * 86_400_000;
/** Allowed clock skew for the Proof_JWT `iat` claim (60 seconds). */
export const IAT_TOLERANCE_MS = 60_000;
/** Maximum request body size in bytes (16 KiB). */
export const MAX_BODY = 16384;
/** Default Nonce_Rate_Limit: requests per client address per window. */
export const DEFAULT_NONCE_RATE_LIMIT = 30;
/** Rate limit window (60 seconds). */
export const RATE_WINDOW_MS = 60_000;
/** Default maximum number of live nonces. */
export const DEFAULT_MAX_NONCES = 1000;
/** Default maximum number of live non-nonce store entries. */
export const DEFAULT_MAX_ENTRIES = 10000;
/** Maximum number of client addresses tracked by the rate limiter. */
export const MAX_TRACKED_CLIENTS = 10000;
