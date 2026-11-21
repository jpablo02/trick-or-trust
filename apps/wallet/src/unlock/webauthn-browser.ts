import {
  WebAuthnError,
  type WebAuthnCreateOptions,
  type WebAuthnCreateResult,
  type WebAuthnGetOptions,
  type WebAuthnGetResult,
  type WebAuthnPort,
} from './webauthn-port';

export interface BrowserWebAuthnConfig {
  readonly rpName: string;
  /** Used for `get`. Defaults to the page's own domain when omitted. */
  readonly rpId?: string;
  readonly timeoutMs?: number;
  readonly credentials?: Pick<CredentialsContainer, 'create' | 'get'>;
}

const DEFAULT_TIMEOUT_MS = 60_000;

/** Copies into a fresh ArrayBuffer-backed view, as the DOM types require. */
const buf = (b: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(b);

function toBytes(b: ArrayBuffer | ArrayBufferView): Uint8Array {
  return b instanceof ArrayBuffer
    ? new Uint8Array(b.slice(0))
    : new Uint8Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}

function mapError(e: unknown): WebAuthnError {
  if (e instanceof WebAuthnError) return e;
  const name = e instanceof Error ? e.name : '';
  if (name === 'NotAllowedError') return new WebAuthnError('cancelled');
  if (name === 'AbortError') return new WebAuthnError('timeout');
  if (name === 'NotSupportedError' || name === 'SecurityError' || name === 'InvalidStateError') {
    return new WebAuthnError('unsupported', name);
  }
  return new WebAuthnError('denied', name || 'unknown');
}

export function createBrowserWebAuthn(config: BrowserWebAuthnConfig): WebAuthnPort {
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const creds = (): Pick<CredentialsContainer, 'create' | 'get'> => {
    const c = config.credentials ?? (typeof navigator === 'undefined' ? undefined : navigator.credentials);
    if (!c) throw new WebAuthnError('unsupported', 'navigator.credentials is not available');
    return c;
  };

  async function run<T>(call: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      return await call(ctl.signal);
    } catch (e) {
      throw mapError(e);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    create(opts: WebAuthnCreateOptions): Promise<WebAuthnCreateResult> {
      return run(async (signal) => {
        const cred = (await creds().create({
          signal,
          publicKey: {
            challenge: buf(opts.challenge),
            rp: { id: opts.rpId, name: config.rpName },
            user: { id: buf(opts.userId), name: 'owner', displayName: 'Owner' },
            pubKeyCredParams: [
              { type: 'public-key', alg: -7 },
              { type: 'public-key', alg: -257 },
            ],
            authenticatorSelection: {
              authenticatorAttachment: 'platform',
              userVerification: 'required',
              residentKey: 'preferred',
            },
            timeout: timeoutMs,
            attestation: 'none',
            extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
          },
        })) as PublicKeyCredential | null;
        if (!cred) throw new WebAuthnError('cancelled');
        const ext = cred.getClientExtensionResults() as { prf?: { enabled?: boolean } };
        return { credentialId: toBytes(cred.rawId), prfEnabled: ext.prf?.enabled === true };
      });
    },

    get(opts: WebAuthnGetOptions): Promise<WebAuthnGetResult> {
      return run(async (signal) => {
        const extensions = (
          opts.prfSalt ? { prf: { eval: { first: buf(opts.prfSalt) } } } : {}
        ) as AuthenticationExtensionsClientInputs;
        const cred = (await creds().get({
          signal,
          publicKey: {
            challenge: buf(opts.challenge),
            ...(config.rpId ? { rpId: config.rpId } : {}),
            allowCredentials: [{ type: 'public-key', id: buf(opts.credentialId) }],
            userVerification: 'required',
            timeout: timeoutMs,
            extensions,
          },
        })) as PublicKeyCredential | null;
        if (!cred) throw new WebAuthnError('cancelled');
        const res = cred.response as AuthenticatorAssertionResponse;
        const ext = cred.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } };
        const first = ext.prf?.results?.first;
        return {
          credentialId: toBytes(cred.rawId),
          clientDataJSON: toBytes(res.clientDataJSON),
          authenticatorData: toBytes(res.authenticatorData),
          ...(first ? { prfOutput: toBytes(first) } : {}),
        };
      });
    },
  };
}
