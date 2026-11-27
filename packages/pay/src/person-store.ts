// Person store (gatekeeper spec, Requirements 16.7 to 16.10): `person.json` in the Agent_Store.
//   { "v": 1, "presentation": "<person presentation>" }
// At most 8 KiB, mode 0600, atomic write. The presentation is the Owner's name inside an SD-JWT presentation: it is never
// logged, printed or put in a message. Nothing verified is cached here: every use verifies again.
import { joinPath } from '@trick-or-trust/guard';
import type { PayFs } from './deps.js';
import { isCredentialText } from './mandate-store.js';

export const PERSON_FILE = 'person.json';
export const PERSON_STORE_VERSION = 1;
export const MAX_PERSON_STORE_BYTES = 8 * 1024;

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

export type PersonStoreParse = { readonly ok: true; readonly presentation: string } | { readonly ok: false };

/** Total and strict: exactly the keys `v` and `presentation`, version 1, a presentation of the credential alphabet. */
export function parsePersonStore(text: unknown): PersonStoreParse {
  try {
    if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_PERSON_STORE_BYTES) return { ok: false };
    const data: unknown = JSON.parse(text);
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return { ok: false };
    const record = data as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length !== 2 || !keys.includes('v') || !keys.includes('presentation')) return { ok: false };
    const presentation = record['presentation'];
    if (record['v'] !== PERSON_STORE_VERSION || !isCredentialText(presentation)) return { ok: false };
    return { ok: true, presentation };
  } catch {
    return { ok: false };
  }
}

export function serializePersonStore(presentation: string): string {
  return `${JSON.stringify({ v: PERSON_STORE_VERSION, presentation })}\n`;
}

export type PersonStoreRead =
  | { readonly ok: true; readonly presentation: string }
  | { readonly ok: false; readonly code: 'person_missing' | 'person_store_unreadable' };

/** A missing file is `person_missing`; anything else that is not valid is `person_store_unreadable`. */
export async function readPersonStore(fs: PayFs, storeDir: string): Promise<PersonStoreRead> {
  const path = joinPath(fs, storeDir, PERSON_FILE);
  try {
    if (!(await fs.exists(path))) return { ok: false, code: 'person_missing' };
    const parsed = parsePersonStore(await fs.readFile(path, MAX_PERSON_STORE_BYTES));
    return parsed.ok ? { ok: true, presentation: parsed.presentation } : { ok: false, code: 'person_store_unreadable' };
  } catch {
    return { ok: false, code: 'person_store_unreadable' };
  }
}

export type PersonStoreWrite = { readonly ok: true } | { readonly ok: false; readonly code: 'person_store_full' | 'person_store_unreadable' };

/** Replaces the stored presentation in one atomic write. The caller has already run every check. */
export async function writePersonStore(fs: PayFs, storeDir: string, presentation: string): Promise<PersonStoreWrite> {
  if (!isCredentialText(presentation)) return { ok: false, code: 'person_store_full' };
  const text = serializePersonStore(presentation);
  if (Buffer.byteLength(text, 'utf8') > MAX_PERSON_STORE_BYTES) return { ok: false, code: 'person_store_full' };
  try {
    await fs.mkdirp(storeDir, DIR_MODE);
    await fs.writeFileAtomic(joinPath(fs, storeDir, PERSON_FILE), text, FILE_MODE);
  } catch {
    return { ok: false, code: 'person_store_unreadable' };
  }
  return { ok: true };
}
