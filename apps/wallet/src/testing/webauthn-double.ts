import {
  WebAuthnError,
  type WebAuthnCreateOptions,
  type WebAuthnCreateResult,
  type WebAuthnGetOptions,
  type WebAuthnGetResult,
  type WebAuthnPort,
} from '../unlock/webauthn-port';

export type DoubleOutcome = 'ok' | 'deny' | 'cancel' | 'timeout';

export interface WebAuthnDoubleOptions {
  readonly rpId?: string;
  readonly origin?: string;
  readonly credentialId?: Uint8Array;
  /** Deterministic PRF output; `undefined` models an authenticator without PRF. */
  readonly prfOutput?: Uint8Array;
  readonly outcome?: DoubleOutcome;
  /** Mutations applied to `get` results so the Assertion_Check can be exercised. */
  readonly mutate?: {
    readonly credentialId?: boolean;
    readonly challenge?: boolean;
    readonly origin?: boolean;
    readonly rpIdHash?: boolean;
    /** Clear the user-verified flag (0x04). */
    readonly userVerified?: boolean;
  };
}

export interface WebAuthnDouble extends WebAuthnPort {
  /** Mutable settings: change between calls. */
  settings: {
    rpId: string;
    origin: string;
    credentialId: Uint8Array;
    prfOutput: Uint8Array | undefined;
    outcome: DoubleOutcome;
    mutate: NonNullable<WebAuthnDoubleOptions['mutate']>;
  };
  readonly createCalls: WebAuthnCreateOptions[];
  readonly getCalls: WebAuthnGetOptions[];
}

const enc = new TextEncoder();

export function base64url(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Deterministic 32-byte PRF output derived from a label. */
export function deterministicPrf(label: string): Uint8Array {
  const out = new Uint8Array(32);
  const bytes = enc.encode(label);
  for (let i = 0; i < 32; i++) out[i] = (bytes[i % Math.max(bytes.length, 1)] ?? 0) ^ (i * 31 + 7);
  return out;
}

const flip = (b: Uint8Array): Uint8Array => {
  const c = new Uint8Array(b);
  c[0] = (c[0] ?? 0) ^ 0xff;
  return c;
};

export function createWebAuthnDouble(options: WebAuthnDoubleOptions = {}): WebAuthnDouble {
  const settings: WebAuthnDouble['settings'] = {
    rpId: options.rpId ?? 'wallet.test',
    origin: options.origin ?? 'https://wallet.test',
    credentialId: options.credentialId ?? new Uint8Array(16).map((_, i) => i + 1),
    prfOutput: options.prfOutput,
    outcome: options.outcome ?? 'ok',
    mutate: options.mutate ?? {},
  };
  const createCalls: WebAuthnCreateOptions[] = [];
  const getCalls: WebAuthnGetOptions[] = [];

  function failIfNeeded(): void {
    switch (settings.outcome) {
      case 'deny':
        throw new WebAuthnError('denied');
      case 'cancel':
        throw new WebAuthnError('cancelled');
      case 'timeout':
        throw new WebAuthnError('timeout');
      case 'ok':
        return;
    }
  }

  return {
    settings,
    createCalls,
    getCalls,
    async create(opts: WebAuthnCreateOptions): Promise<WebAuthnCreateResult> {
      createCalls.push(opts);
      failIfNeeded();
      return { credentialId: new Uint8Array(settings.credentialId), prfEnabled: settings.prfOutput !== undefined };
    },
    async get(opts: WebAuthnGetOptions): Promise<WebAuthnGetResult> {
      getCalls.push(opts);
      failIfNeeded();
      const m = settings.mutate;
      const challenge = m.challenge ? flip(opts.challenge) : opts.challenge;
      const clientData = JSON.stringify({
        type: 'webauthn.get',
        challenge: base64url(challenge),
        origin: m.origin ? `${settings.origin}.evil.example` : settings.origin,
      });
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(settings.rpId)));
      const authData = new Uint8Array(37);
      authData.set(m.rpIdHash ? flip(hash) : hash, 0);
      authData[32] = m.userVerified ? 0x01 : 0x05; // UP, plus UV unless cleared
      const credentialId = m.credentialId ? flip(opts.credentialId) : new Uint8Array(opts.credentialId);
      return {
        credentialId,
        clientDataJSON: enc.encode(clientData),
        authenticatorData: authData,
        ...(opts.prfSalt && settings.prfOutput ? { prfOutput: new Uint8Array(settings.prfOutput) } : {}),
      };
    },
  };
}
