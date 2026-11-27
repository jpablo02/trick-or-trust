// Mandate_Store (Requirements 8.11, 8.15): `mandates.json` in the Agent_Store.
//   { "v": 1, "mandates": [ { "credential": "<mandate credential>" } ] }
// At most 16 mandates and 64 KiB. Nothing verified is cached: every decision verifies again (see `mandates.ts`).
// A store that is unreadable, malformed, too large or of an unknown version fails; it is never replaced.
import { joinPath } from '@trick-or-trust/guard';
import type { PayFs } from './deps.js';

export const MANDATES_FILE = 'mandates.json';
export const MANDATE_STORE_VERSION = 1;
export const MAX_MANDATES = 16;
export const MAX_MANDATE_STORE_BYTES = 64 * 1024;
/** The Relay hands over a credential of at most 8 KiB. */
export const MAX_CREDENTIAL_LENGTH = 8192;

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
/** An SD-JWT VC is base64url segments joined by `.` and `~`. */
const CREDENTIAL = /^[A-Za-z0-9._~-]+$/;

export type MandateStoreParse = { readonly ok: true; readonly credentials: string[] } | { readonly ok: false };

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

export function isCredentialText(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= MAX_CREDENTIAL_LENGTH && CREDENTIAL.test(value);
}

/** Total and strict. Returns the credential strings in file order. */
export function parseMandateStore(text: unknown): MandateStoreParse {
  try {
    if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_MANDATE_STORE_BYTES) return { ok: false };
    const data: unknown = JSON.parse(text);
    if (!hasExactKeys(data, ['v', 'mandates']) || data['v'] !== MANDATE_STORE_VERSION) return { ok: false };
    const raw = data['mandates'];
    if (!Array.isArray(raw) || raw.length > MAX_MANDATES) return { ok: false };
    const credentials: string[] = [];
    for (const item of raw as unknown[]) {
      if (!hasExactKeys(item, ['credential']) || !isCredentialText(item['credential'])) return { ok: false };
      credentials.push(item['credential']);
    }
    return { ok: true, credentials };
  } catch {
    return { ok: false };
  }
}

export function serializeMandateStore(credentials: readonly string[]): string {
  return `${JSON.stringify({ v: MANDATE_STORE_VERSION, mandates: credentials.map((credential) => ({ credential })) })}\n`;
}

export type MandateStoreRead =
  | { readonly ok: true; readonly credentials: string[] }
  | { readonly ok: false; readonly code: 'mandate_store_unreadable' };

/** A missing file is an empty store (nothing delivered yet). Anything else that is not valid fails. */
export async function readMandateStore(fs: PayFs, storeDir: string): Promise<MandateStoreRead> {
  const path = joinPath(fs, storeDir, MANDATES_FILE);
  try {
    if (!(await fs.exists(path))) return { ok: true, credentials: [] };
    const parsed = parseMandateStore(await fs.readFile(path, MAX_MANDATE_STORE_BYTES));
    return parsed.ok ? { ok: true, credentials: parsed.credentials } : { ok: false, code: 'mandate_store_unreadable' };
  } catch {
    return { ok: false, code: 'mandate_store_unreadable' };
  }
}

export type MandateStoreAdd =
  | { readonly ok: true; readonly added: boolean }
  | { readonly ok: false; readonly code: 'mandate_store_unreadable' | 'mandate_store_full' };

/**
 * Appends one credential (used by `ttt-pay mandate receive` and `import`). The same credential twice is not
 * added twice. Refuses with `mandate_store_full` when 16 mandates or 64 KiB would be passed, and with
 * `mandate_store_unreadable` for a damaged store, which stays as it is.
 */
export async function addMandate(fs: PayFs, storeDir: string, credential: string): Promise<MandateStoreAdd> {
  if (!isCredentialText(credential)) return { ok: false, code: 'mandate_store_full' };
  const current = await readMandateStore(fs, storeDir);
  if (!current.ok) return current;
  if (current.credentials.includes(credential)) return { ok: true, added: false };
  const next = [...current.credentials, credential];
  if (next.length > MAX_MANDATES) return { ok: false, code: 'mandate_store_full' };
  const text = serializeMandateStore(next);
  if (Buffer.byteLength(text, 'utf8') > MAX_MANDATE_STORE_BYTES) return { ok: false, code: 'mandate_store_full' };
  try {
    await fs.mkdirp(storeDir, DIR_MODE);
    await fs.writeFileAtomic(joinPath(fs, storeDir, MANDATES_FILE), text, FILE_MODE);
  } catch {
    return { ok: false, code: 'mandate_store_unreadable' };
  }
  return { ok: true, added: true };
}
