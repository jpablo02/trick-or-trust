// Lazy signer (Requirements 6.7, 6.8): the `ClientEvmSigner` handed to `ExactEvmScheme`. It knows the address
// from the public part of `pay-key.json`. The key is decrypted for one signature and every reference is dropped
// in a `finally`. The key never sits in a module variable, a closure or the signer object.
import type { Dpapi, Fs } from '@trick-or-trust/guard';
import type { ClientEvmSigner } from '@x402/evm';
import { privateKeyToAccount } from 'viem/accounts';
import { loadPayKey, readPayKeyPublic } from './pay-key.js';

export type SignerErrorCode = 'key_unreadable' | 'payment_failed';

/** The only error the signer throws. Fixed text: no key, no path, no cause. The x402 client copies `message`. */
export class PaySignerError extends Error {
  readonly code: SignerErrorCode;
  constructor(code: SignerErrorCode) {
    super(code);
    this.name = 'PaySignerError';
    this.code = code;
  }
}

export interface LazySignerDeps {
  readonly fs: Pick<Fs, 'exists' | 'readFile' | 'platform' | 'homedir'>;
  readonly storeDir: string;
  /** Needed for a V2 (DPAPI) key file. */
  readonly dpapi?: Dpapi | undefined;
}

export type LazySignerResult =
  | { readonly ok: true; readonly signer: ClientEvmSigner }
  | { readonly ok: false; readonly code: 'key_unreadable' };

type TypedData = Parameters<ClientEvmSigner['signTypedData']>[0];

/**
 * Builds the signer from the public part of the key file (the address). Nothing is decrypted here.
 * Each `signTypedData` call loads the key, checks that its address equals the file's, signs with `viem`,
 * and drops the key. Any failure throws a `PaySignerError` with a code only.
 */
export async function createLazySigner(deps: LazySignerDeps): Promise<LazySignerResult> {
  const publicPart = await readPayKeyPublic(deps.fs, deps.storeDir);
  if (!publicPart.ok) return { ok: false, code: 'key_unreadable' };
  const address = publicPart.address;

  const signer: ClientEvmSigner = {
    address,
    async signTypedData(message: TypedData): Promise<`0x${string}`> {
      let key: `0x${string}` | undefined;
      try {
        const loaded = await loadPayKey(deps.fs, deps.storeDir, deps.dpapi);
        if (!loaded.ok || loaded.address.toLowerCase() !== address.toLowerCase()) throw new PaySignerError('key_unreadable');
        key = loaded.privateKey;
        const account = privateKeyToAccount(key);
        return await account.signTypedData(message as unknown as Parameters<typeof account.signTypedData>[0]);
      } catch (error: unknown) {
        throw error instanceof PaySignerError ? error : new PaySignerError('payment_failed');
      } finally {
        key = undefined;
      }
    },
  };
  return { ok: true, signer };
}
