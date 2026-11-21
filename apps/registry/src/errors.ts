import type { Random } from './deps.js';

export type ErrorCode =
  | 'invalid_request'
  | 'invalid_grant'
  | 'unsupported_grant_type'
  | 'invalid_token'
  | 'invalid_proof'
  | 'invalid_nonce'
  | 'unsupported_credential_type'
  | 'server_error'
  | 'payload_too_large'
  | 'not_found'
  | 'method_not_allowed'
  | 'access_denied'
  | 'invalid_state'
  | 'temporarily_unavailable'
  | 'too_many_requests';

export interface OAuthErrorBody {
  error: ErrorCode;
  error_description: string;
  [extra: string]: unknown;
}

/** HTTP status for each error code. */
export const ERROR_STATUS: Readonly<Record<ErrorCode, 400 | 401 | 403 | 404 | 405 | 413 | 429 | 500 | 503>> = {
  invalid_request: 400,
  invalid_grant: 400,
  unsupported_grant_type: 400,
  invalid_token: 401,
  invalid_proof: 400,
  invalid_nonce: 400,
  unsupported_credential_type: 400,
  server_error: 500,
  payload_too_large: 413,
  not_found: 404,
  method_not_allowed: 405,
  access_denied: 403,
  invalid_state: 400,
  temporarily_unavailable: 503,
  too_many_requests: 429,
};

export function statusFor(code: ErrorCode): number {
  return ERROR_STATUS[code];
}

/** Error thrown or returned inside handlers; carries the code, description and optional extra body members. */
export class OAuthError extends Error {
  readonly code: ErrorCode;
  readonly description: string;
  readonly extra?: Record<string, unknown>;

  constructor(code: ErrorCode, description: string, extra?: Record<string, unknown>) {
    super(description);
    this.name = 'OAuthError';
    this.code = code;
    this.description = description;
    if (extra !== undefined) this.extra = extra;
  }

  get status(): number {
    return statusFor(this.code);
  }

  body(): OAuthErrorBody {
    return errorBody(this.code, this.description, this.extra);
  }
}

/** Builds the OAuth error body. `error` and `error_description` always win over `extra`. */
export function errorBody(
  code: ErrorCode,
  description: string,
  extra?: Record<string, unknown>,
): OAuthErrorBody {
  return { ...extra, error: code, error_description: description };
}

/** base64url (no padding) of 16 random bytes, 128 bits. */
export function randomToken(random: Random): string {
  return Buffer.from(random(16)).toString('base64url');
}
