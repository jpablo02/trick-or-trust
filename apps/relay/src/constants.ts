/** Maximum request body size in bytes (8 KiB). Larger bodies get 413. */
export const MAX_BODY_BYTES = 8192;
/** Maximum lifetime of any stored entry (300 seconds). */
export const ENTRY_LIFETIME_MS = 300_000;
/** How long a response poll is held open before answering 204 (25 seconds). */
export const POLL_HOLD_MS = 25_000;
/** Interval of the purge timer (30 seconds). */
export const PURGE_INTERVAL_MS = 30_000;
/** Rate limit window (60 seconds). */
export const RATE_WINDOW_MS = 60_000;

export const DEFAULT_PORT = 8788;
export const DEFAULT_RATE_LIMIT_PER_MINUTE = 120;
export const MAX_RATE_LIMIT_PER_MINUTE = 10_000;
export const DEFAULT_MAX_CHALLENGES = 1000;
export const MAX_MAX_CHALLENGES = 100_000;
export const DEFAULT_MAX_POLLS = 200;
export const MAX_MAX_POLLS = 10_000;
