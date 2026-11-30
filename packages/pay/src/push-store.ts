// Agent push store (wallet-push design, section 3): `vapid-keys.json` and `push-subscription.json` in the Agent_Store.
//   vapid-keys.json          { "v": 1, "publicKey": "...", "privateKey": "..." }
//   push-subscription.json   { "v": 1, "subscription": { "endpoint": "...", "keys": { "p256dh": "...", "auth": "..." } } }
// Both files are mode 0600. An existing VAPID file is reused byte for byte; an invalid one is never overwritten.
// The private key and the subscription are never put in a result, a message or a log.
import {
  joinPath,
  MAX_STORE_FILE_BYTES,
  PUSH_SUBSCRIPTION_FILE,
  STORE_FORMAT_VERSION,
  VAPID_FILE,
  type VapidKeys,
} from '@trick-or-trust/guard';
import type { PushSubscriptionJson } from '@trick-or-trust/guard/wire';
import type { PayFs } from './deps.js';

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

export type EnsureVapidResult =
  | { readonly ok: true; readonly publicKey: string; readonly created: boolean }
  | { readonly ok: false; readonly code: 'vapid_invalid' | 'vapid_store_failed' };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const nonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/** Total: the public key of a valid VAPID file text, or `undefined`. */
export function parseVapidFile(text: string): string | undefined {
  try {
    const data: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    if (!isRecord(data) || data['v'] !== STORE_FORMAT_VERSION) return undefined;
    return nonEmptyString(data['publicKey']) && nonEmptyString(data['privateKey']) ? data['publicKey'] : undefined;
  } catch {
    return undefined;
  }
}

async function readExisting(fs: PayFs, path: string): Promise<EnsureVapidResult> {
  try {
    const publicKey = parseVapidFile(await fs.readFile(path, MAX_STORE_FILE_BYTES));
    return publicKey === undefined ? { ok: false, code: 'vapid_invalid' } : { ok: true, publicKey, created: false };
  } catch {
    return { ok: false, code: 'vapid_invalid' };
  }
}

/**
 * Creates the VAPID keys (mode 0600, never replacing a file) or reuses the stored ones unchanged.
 * An existing file that is unreadable or invalid is left as it is and reported as `vapid_invalid`.
 */
export async function ensureVapidKeys(fs: PayFs, storeDir: string, generate: () => VapidKeys): Promise<EnsureVapidResult> {
  const path = joinPath(fs, storeDir, VAPID_FILE);
  try {
    if (await fs.exists(path)) return await readExisting(fs, path);
    const keys = generate();
    if (!nonEmptyString(keys.publicKey) || !nonEmptyString(keys.privateKey)) return { ok: false, code: 'vapid_store_failed' };
    const text = `${JSON.stringify({ v: STORE_FORMAT_VERSION, publicKey: keys.publicKey, privateKey: keys.privateKey })}\n`;
    await fs.mkdirp(storeDir, DIR_MODE);
    const made = await fs.createExclusive(path, text, FILE_MODE);
    if (made === 'exists') return await readExisting(fs, path);
    return { ok: true, publicKey: keys.publicKey, created: true };
  } catch {
    return { ok: false, code: 'vapid_store_failed' };
  }
}

export type StorePushResult = { readonly ok: true } | { readonly ok: false; readonly code: 'push_store_failed' };

/** Replaces the stored subscription in one atomic write (mode 0600). The caller has already validated it. */
export async function storePushSubscription(
  fs: PayFs,
  storeDir: string,
  subscription: PushSubscriptionJson,
): Promise<StorePushResult> {
  const text = `${JSON.stringify({ v: STORE_FORMAT_VERSION, subscription })}\n`;
  try {
    await fs.mkdirp(storeDir, DIR_MODE);
    await fs.writeFileAtomic(joinPath(fs, storeDir, PUSH_SUBSCRIPTION_FILE), text, FILE_MODE);
  } catch {
    return { ok: false, code: 'push_store_failed' };
  }
  return { ok: true };
}
