/** The seam between the Unlock_Gate and the platform authenticator. */

export interface WebAuthnCreateOptions {
  readonly challenge: Uint8Array;
  readonly rpId: string;
  readonly userId: Uint8Array;
}

export interface WebAuthnCreateResult {
  readonly credentialId: Uint8Array;
  readonly prfEnabled: boolean;
}

export interface WebAuthnGetOptions {
  readonly challenge: Uint8Array;
  readonly credentialId: Uint8Array;
  readonly prfSalt?: Uint8Array;
}

export interface WebAuthnGetResult {
  readonly credentialId: Uint8Array;
  readonly clientDataJSON: Uint8Array;
  readonly authenticatorData: Uint8Array;
  readonly prfOutput?: Uint8Array;
}

export interface WebAuthnPort {
  create(opts: WebAuthnCreateOptions): Promise<WebAuthnCreateResult>;
  get(opts: WebAuthnGetOptions): Promise<WebAuthnGetResult>;
}

/**
 * - `cancelled`: the Owner dismissed the prompt.
 * - `denied`: the authenticator refused (verification failed).
 * - `timeout`: the prompt did not finish in time.
 * - `unsupported`: the browser or authenticator cannot do the request.
 */
export type WebAuthnErrorCode = 'cancelled' | 'denied' | 'timeout' | 'unsupported';

export class WebAuthnError extends Error {
  readonly code: WebAuthnErrorCode;
  constructor(code: WebAuthnErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'WebAuthnError';
    this.code = code;
  }
}
