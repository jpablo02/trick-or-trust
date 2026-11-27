/**
 * Pure parsers for the agent-payments files (Pay_Key, Mandate_Store, spend ledger). They read only what
 * the Doctor prints: the key protection level and counts. They follow the strict shapes of `packages/pay`
 * (the Doctor does not depend on that package). Secret members (`privateKey`, `blob`) are returned
 * separately so the caller can register them in the SecretRegistry and never print them.
 */
export const PAY_KEY_FILE = 'pay-key.json';
export const MANDATES_FILE = 'mandates.json';
export const LEDGER_FILE = 'payment-spend.json';
export const MAX_PAY_KEY_BYTES = 16 * 1024;
export const MAX_MANDATE_STORE_BYTES = 64 * 1024;
export const MAX_LEDGER_BYTES = 128 * 1024;
const MAX_MANDATES = 16;
const MAX_LEDGER_ENTRIES = 1000;
const MAX_ID_LENGTH = 256;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const PRIVATE_KEY = /^0x[0-9a-fA-F]{64}$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const CREDENTIAL = /^[A-Za-z0-9._~-]+$/;
const MAX_CREDENTIAL_LENGTH = 8192;

export type PayKeyProtection = 'plain-file' | 'dpapi';
export interface PayKeyPublic {
  readonly protection: PayKeyProtection;
  /** Values that must never be printed. */
  readonly secrets: readonly string[];
}

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}
function json(text: string): unknown {
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
}

/** Total and strict: V1 `{v,address,privateKey}` or V2 `{v,protection:"dpapi",address,blob}`, else undefined. */
export function parsePayKeyPublic(text: string): PayKeyPublic | undefined {
  try {
    const data = json(text);
    if (hasExactKeys(data, ['v', 'address', 'privateKey']) && data['v'] === 1) {
      const { address, privateKey } = data;
      if (typeof address !== 'string' || !ADDRESS.test(address)) return undefined;
      if (typeof privateKey !== 'string' || !PRIVATE_KEY.test(privateKey)) return undefined;
      return { protection: 'plain-file', secrets: [privateKey] };
    }
    if (hasExactKeys(data, ['v', 'protection', 'address', 'blob']) && data['v'] === 2) {
      const { protection, address, blob } = data;
      if (protection !== 'dpapi' || typeof address !== 'string' || !ADDRESS.test(address)) return undefined;
      if (typeof blob !== 'string' || blob.length === 0 || !BASE64.test(blob)) return undefined;
      return { protection: 'dpapi', secrets: [blob] };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** The number of mandates in a valid store, or undefined. Credentials are not returned. */
export function countMandates(text: string): number | undefined {
  try {
    if (Buffer.byteLength(text, 'utf8') > MAX_MANDATE_STORE_BYTES) return undefined;
    const data = json(text);
    if (!hasExactKeys(data, ['v', 'mandates']) || data['v'] !== 1) return undefined;
    const raw = data['mandates'];
    if (!Array.isArray(raw) || raw.length > MAX_MANDATES) return undefined;
    for (const item of raw as unknown[]) {
      if (!hasExactKeys(item, ['credential'])) return undefined;
      const c = item['credential'];
      if (typeof c !== 'string' || c.length < 1 || c.length > MAX_CREDENTIAL_LENGTH || !CREDENTIAL.test(c)) {
        return undefined;
      }
    }
    return raw.length;
  } catch {
    return undefined;
  }
}

/** The number of entries in a valid version 1 spend ledger, or undefined. */
export function countLedgerEntries(text: string): number | undefined {
  try {
    if (Buffer.byteLength(text, 'utf8') > MAX_LEDGER_BYTES) return undefined;
    const data = json(text);
    if (!hasExactKeys(data, ['v', 'entries']) || data['v'] !== 1) return undefined;
    const raw = data['entries'];
    if (!Array.isArray(raw) || raw.length > MAX_LEDGER_ENTRIES) return undefined;
    for (const item of raw as unknown[]) {
      if (!hasExactKeys(item, ['at', 'amount', 'mandateId'])) return undefined;
      const { at, amount, mandateId } = item;
      if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0) return undefined;
      if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 1) return undefined;
      if (mandateId !== null && (typeof mandateId !== 'string' || mandateId.length < 1 || mandateId.length > MAX_ID_LENGTH)) {
        return undefined;
      }
    }
    return raw.length;
  } catch {
    return undefined;
  }
}
