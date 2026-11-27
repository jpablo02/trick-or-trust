// Pay_Key file (Requirement 6; design, "Files in the Agent_Store"): the agent's Ethereum key in `pay-key.json`.
//   V1 (POSIX, mode 0600): { "v": 1, "address": "0x..", "privateKey": "0x<64 hex>" }
//   V2 (Windows, DPAPI):   { "v": 2, "protection": "dpapi", "address": "0x..", "blob": "<base64 DPAPI blob>" }
// The V2 blob protects the base64 of the key's `0x` hex text, as the identity key's blob protects its JWK text.
// Parse and print are pure. `readPayKeyPublic` returns the address and the protection level only.
// `loadPayKey` returns the key itself: only `signer.ts` calls it, at the moment of one signature.
import { joinPath, type Dpapi, type Fs } from '@trick-or-trust/guard';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

export const PAY_KEY_FILE = 'pay-key.json';
export const MAX_PAY_KEY_FILE_BYTES = 16 * 1024;

type Hex = `0x${string}`;

export interface PayKeyFileV1 {
  readonly v: 1;
  readonly address: Hex;
  readonly privateKey: Hex;
}

export interface PayKeyFileV2 {
  readonly v: 2;
  readonly protection: 'dpapi';
  readonly address: Hex;
  /** Base64 DPAPI `CurrentUser` blob. */
  readonly blob: string;
}

export type PayKeyFile = PayKeyFileV1 | PayKeyFileV2;
export type PayKeyProtection = 'plain-file' | 'dpapi';

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const PRIVATE_KEY = /^0x[0-9a-fA-F]{64}$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

/** Total and strict: any text that is not a valid V1 or V2 file gives `undefined`. A BOM is ignored. */
export function parsePayKeyFile(text: unknown): PayKeyFile | undefined {
  try {
    if (typeof text !== 'string') return undefined;
    const data: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    if (hasExactKeys(data, ['v', 'address', 'privateKey']) && data['v'] === 1) {
      const { address, privateKey } = data;
      if (typeof address !== 'string' || !ADDRESS.test(address)) return undefined;
      if (typeof privateKey !== 'string' || !PRIVATE_KEY.test(privateKey)) return undefined;
      return { v: 1, address: address as Hex, privateKey: privateKey as Hex };
    }
    if (hasExactKeys(data, ['v', 'protection', 'address', 'blob']) && data['v'] === 2) {
      const { protection, address, blob } = data;
      if (protection !== 'dpapi' || typeof address !== 'string' || !ADDRESS.test(address)) return undefined;
      if (typeof blob !== 'string' || blob.length === 0 || !BASE64.test(blob)) return undefined;
      return { v: 2, protection: 'dpapi', address: address as Hex, blob };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function printPayKeyFile(file: PayKeyFile): string {
  const out =
    file.v === 1
      ? { v: 1, address: file.address, privateKey: file.privateKey }
      : { v: 2, protection: file.protection, address: file.address, blob: file.blob };
  return `${JSON.stringify(out)}\n`;
}

/** The address of a private key (viem). Throws on a malformed key; callers pass keys they just generated. */
export function addressOf(privateKey: Hex): Hex {
  return privateKeyToAccount(privateKey).address;
}

/** V1 file for a key, with its address derived by viem. */
export function payKeyV1(privateKey: Hex): PayKeyFileV1 {
  return { v: 1, address: addressOf(privateKey), privateKey };
}

/** V2 file from the address and the DPAPI blob of `plainForDpapi(privateKey)`. */
export function payKeyV2(address: Hex, blob: string): PayKeyFileV2 {
  return { v: 2, protection: 'dpapi', address, blob };
}

/** What DPAPI protects for a V2 file: the base64 of the key's `0x` hex text. */
export function plainForDpapi(privateKey: Hex): string {
  return Buffer.from(privateKey, 'utf8').toString('base64');
}

export type PayKeyPublic =
  | { readonly ok: true; readonly address: Hex; readonly protection: PayKeyProtection }
  | { readonly ok: false; readonly reason: 'missing' | 'unreadable' | 'malformed' };

async function readFile(fs: Pick<Fs, 'exists' | 'readFile'>, storeDir: string): Promise<{ file: PayKeyFile } | { reason: 'missing' | 'unreadable' | 'malformed' }> {
  const path = joinPath(fs as Fs, storeDir, PAY_KEY_FILE);
  let text: string;
  try {
    if (!(await fs.exists(path))) return { reason: 'missing' };
    text = await fs.readFile(path, MAX_PAY_KEY_FILE_BYTES);
  } catch {
    return { reason: 'unreadable' };
  }
  const file = parsePayKeyFile(text);
  return file === undefined ? { reason: 'malformed' } : { file };
}

/** Address and protection level only. Used by `ttt-agent status`, the Doctor and the lazy signer. No key is read out. */
export async function readPayKeyPublic(fs: Pick<Fs, 'exists' | 'readFile' | 'platform' | 'homedir'>, storeDir: string): Promise<PayKeyPublic> {
  const read = await readFile(fs, storeDir);
  if ('reason' in read) return { ok: false, reason: read.reason };
  return { ok: true, address: read.file.address, protection: read.file.v === 1 ? 'plain-file' : 'dpapi' };
}

export type LoadedPayKey =
  | { readonly ok: true; readonly address: Hex; readonly privateKey: Hex }
  | { readonly ok: false; readonly code: 'key_unreadable' };

const UNREADABLE: LoadedPayKey = { ok: false, code: 'key_unreadable' };

async function keyFromBlob(fs: Pick<Fs, 'platform'>, file: PayKeyFileV2, dpapi: Dpapi | undefined): Promise<Hex | undefined> {
  if (dpapi === undefined || fs.platform() !== 'win32') return undefined;
  const plain = await dpapi.unprotect(file.blob);
  if (!plain.ok) return undefined;
  const text = Buffer.from(plain.value, 'base64').toString('utf8');
  return PRIVATE_KEY.test(text) ? (text as Hex) : undefined;
}

/**
 * Reads the key (V2: DPAPI decrypt) and checks that the address it derives equals the address in the file.
 * Every failure is `key_unreadable` with no detail. The caller must drop the result when it is done.
 */
export async function loadPayKey(
  fs: Pick<Fs, 'exists' | 'readFile' | 'platform' | 'homedir'>,
  storeDir: string,
  dpapi?: Dpapi,
): Promise<LoadedPayKey> {
  try {
    const read = await readFile(fs, storeDir);
    if ('reason' in read) return UNREADABLE;
    const file = read.file;
    const privateKey = file.v === 1 ? file.privateKey : await keyFromBlob(fs, file, dpapi);
    if (privateKey === undefined) return UNREADABLE;
    if (addressOf(privateKey).toLowerCase() !== file.address.toLowerCase()) return UNREADABLE;
    return { ok: true, address: file.address, privateKey };
  } catch {
    return UNREADABLE;
  }
}

export type NewPayKey =
  | { readonly ok: true; readonly address: Hex; /** Text of `pay-key.json`. It holds the key (V1) or its DPAPI blob (V2). Write it, never print it. */ readonly text: string }
  | { readonly ok: false; readonly code: 'dpapi_unsupported' | 'dpapi_failed' | 'dpapi_timeout' | 'dpapi_bad_output' | 'key_failed' };

/**
 * Generates a key with viem and returns the text of the key file. Windows (`win32`): the base64 key text is protected
 * with DPAPI `CurrentUser` (V2), and a missing `dpapi` is `dpapi_unsupported`. Elsewhere: V1. `generate` is a test seam.
 * Only `keygen` calls this. Failures carry a fixed code and never the key.
 */
export async function createPayKeyFile(
  platform: 'posix' | 'win32',
  dpapi: Dpapi | undefined,
  generate: () => Hex = generatePrivateKey,
): Promise<NewPayKey> {
  try {
    const key = generate();
    if (!PRIVATE_KEY.test(key)) return { ok: false, code: 'key_failed' };
    const address = addressOf(key);
    if (platform !== 'win32') return { ok: true, address, text: printPayKeyFile(payKeyV1(key)) };
    if (dpapi === undefined) return { ok: false, code: 'dpapi_unsupported' };
    const blob = await dpapi.protect(plainForDpapi(key));
    if (!blob.ok) return { ok: false, code: blob.code };
    return { ok: true, address, text: printPayKeyFile(payKeyV2(address, blob.value)) };
  } catch {
    return { ok: false, code: 'key_failed' };
  }
}