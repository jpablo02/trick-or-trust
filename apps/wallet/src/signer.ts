import type { Signer } from '@trick-or-trust/seal';
import { base64url } from 'jose';
import type { Grant, GrantLedger, GrantPurpose } from './unlock/grant-ledger';
import type { KeyStore } from './store/types';

export type SignerErrorCode =
  | 'no_grant'
  | 'grant_consumed'
  | 'grant_expired'
  | 'wrong_step'
  | 'key_missing'
  | 'sign_failed';

export class SignerError extends Error {
  readonly code: SignerErrorCode;
  constructor(code: SignerErrorCode, options?: { cause?: unknown }) {
    super(`signer: ${code}`, options);
    this.name = 'SignerError';
    this.code = code;
  }
}

export interface OwnerSignerArgs {
  grant: Grant | undefined;
  /** Which step of the grant this Signer serves. */
  step: GrantPurpose;
  ledger: GrantLedger;
  store: Pick<KeyStore, 'getOwner'>;
  clock: () => number;
  subtle?: Pick<SubtleCrypto, 'sign'>;
}

const TAKE_CODES = {
  wrong_step: 'wrong_step',
  consumed: 'grant_consumed',
  expired: 'grant_expired',
  unknown: 'no_grant',
} as const satisfies Record<string, SignerErrorCode>;

const SIGNATURE_BYTES = 64;

/**
 * A Seal Signer backed by the Owner key. Each `sign` call consumes the named step of the
 * grant before any key is used, and never creates or substitutes a key.
 */
export async function createOwnerSigner(args: OwnerSignerArgs): Promise<Signer> {
  const { grant, step, ledger, store, clock } = args;
  const record = await store.getOwner();
  if (record === undefined) {
    if (grant !== undefined) ledger.release(grant);
    throw new SignerError('key_missing');
  }
  const publicJwk = Object.freeze({ ...record.publicJwk }) as typeof record.publicJwk;

  const sign = async (data: string): Promise<string> => {
    if (grant === undefined) throw new SignerError('no_grant');
    const isLast = grant.steps[grant.steps.length - 1] === step;
    try {
      const taken = ledger.take(grant, step, clock());
      if (!taken.ok) throw new SignerError(TAKE_CODES[taken.reason]);
      const key = taken.key ?? (record.mode === 'policy' ? record.privateKey : undefined);
      if (key === undefined) throw new SignerError('key_missing');
      let bytes: Uint8Array;
      try {
        const subtle = args.subtle ?? globalThis.crypto.subtle;
        const sig = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(data));
        bytes = new Uint8Array(sig);
      } catch (cause) {
        throw new SignerError('sign_failed', { cause });
      }
      if (bytes.length !== SIGNATURE_BYTES) throw new SignerError('sign_failed');
      if (isLast) ledger.release(grant);
      return base64url.encode(bytes);
    } catch (err) {
      ledger.release(grant);
      throw err instanceof SignerError ? err : new SignerError('sign_failed', { cause: err });
    }
  };

  return Object.freeze({ publicJwk, sign });
}
