export interface BrowserSession {
  sid: string;
  name?: string;
  currentCode?: string;
  expiresAt: number;
}

export interface OAuthState {
  state: string;
  sid: string;
  expiresAt: number;
}

export interface PreAuthCode {
  code: string;
  sid: string;
  name: string;
  expiresAt: number;
}

export interface AccessGrant {
  token: string;
  name: string;
  expiresAt: number;
}

/** From POST /nonce, the token response or an invalid_nonce retry. */
export interface NonceEntry {
  nonce: string;
  expiresAt: number;
}

/** Thrown by a put operation when the store is at capacity. Existing entries stay unchanged. */
export class StoreFullError extends Error {
  constructor(message = 'Issuance store is full') {
    super(message);
    this.name = 'StoreFullError';
  }
}

/**
 * All time-dependent behavior uses a clock injected into the implementation.
 * Every `consume*` operation is atomic and succeeds at most once per value.
 */
export interface IssuanceStore {
  /** Throws StoreFullError at capacity. */
  putSession(s: BrowserSession): Promise<void>;
  getSession(sid: string): Promise<BrowserSession | undefined>;
  putOAuthState(s: OAuthState): Promise<void>;
  /** True once, only if the sid matches and the state is not expired. */
  consumeOAuthState(state: string, sid: string): Promise<boolean>;
  /** Invalidates the session's previous unredeemed code. */
  putPreAuthCode(c: PreAuthCode): Promise<void>;
  consumePreAuthCode(code: string): Promise<PreAuthCode | undefined>;
  putAccessGrant(g: AccessGrant): Promise<void>;
  /** Undefined if absent, expired or consumed. */
  getAccessGrant(token: string): Promise<AccessGrant | undefined>;
  consumeAccessGrant(token: string): Promise<boolean>;
  /** Throws StoreFullError when the nonce maximum is reached. */
  putNonce(n: NonceEntry): Promise<void>;
  /** True once, only if issued by the Registry and not expired. */
  consumeNonce(nonce: string): Promise<boolean>;
}
