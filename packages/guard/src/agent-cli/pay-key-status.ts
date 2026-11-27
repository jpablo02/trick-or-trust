// `ttt-agent status`: the Payer_Address and protection level of the Pay_Key (agent-payments Requirement 6.10).
// Guard cannot import the pay package, so this reads only the public members of `pay-key.json` with the same strict
// shapes as `packages/pay/src/pay-key.ts`. `privateKey` and `blob` are validated for shape and never returned or printed.
import type { Fs } from '../deps.js';
import { joinPath } from '../keystore.js';

export const PAY_KEY_FILE = 'pay-key.json';
const MAX_PAY_KEY_FILE_BYTES = 16 * 1024;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const PRIVATE_KEY = /^0x[0-9a-fA-F]{64}$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export const PAY_KEY_STATUS_MESSAGES = {
  address: 'Payer_Address: {address}',
  protection: 'Payment key protection: {level}',
  unreadable: 'The payment key file could not be read or is not valid.',
} as const;

export interface PayKeyPublic {
  readonly address: string;
  readonly protection: 'plain-file' | 'dpapi';
}

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

/** Total and strict: a V1 or V2 file gives its address and protection level, anything else `undefined`. */
export function parsePayKeyPublic(text: unknown): PayKeyPublic | undefined {
  try {
    if (typeof text !== 'string') return undefined;
    const data: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    if (hasExactKeys(data, ['v', 'address', 'privateKey']) && data['v'] === 1) {
      const { address, privateKey } = data;
      if (typeof address !== 'string' || !ADDRESS.test(address)) return undefined;
      if (typeof privateKey !== 'string' || !PRIVATE_KEY.test(privateKey)) return undefined;
      return { address, protection: 'plain-file' };
    }
    if (hasExactKeys(data, ['v', 'protection', 'address', 'blob']) && data['v'] === 2) {
      const { protection, address, blob } = data;
      if (protection !== 'dpapi' || typeof address !== 'string' || !ADDRESS.test(address)) return undefined;
      if (typeof blob !== 'string' || blob.length === 0 || !BASE64.test(blob)) return undefined;
      return { address, protection: 'dpapi' };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * The lines `status` adds for the Pay_Key. No file gives no lines (a store without payments looks as before).
 * A file that cannot be read or parsed gives one fixed line. Never throws, never returns key material.
 */
export async function payKeyStatusLines(fs: Fs, storeDir: string): Promise<string[]> {
  try {
    const path = joinPath(fs, storeDir, PAY_KEY_FILE);
    if (!(await fs.exists(path))) return [];
    const pub = parsePayKeyPublic(await fs.readFile(path, MAX_PAY_KEY_FILE_BYTES));
    if (pub === undefined) return [PAY_KEY_STATUS_MESSAGES.unreadable];
    return [
      PAY_KEY_STATUS_MESSAGES.address.replace('{address}', pub.address),
      PAY_KEY_STATUS_MESSAGES.protection.replace('{level}', pub.protection),
    ];
  } catch {
    return [PAY_KEY_STATUS_MESSAGES.unreadable];
  }
}
