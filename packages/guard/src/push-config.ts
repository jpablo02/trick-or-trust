// Reader for the Web Push files in the Agent_Store (wallet-push design, section 3).
//
//   vapid-keys.json          { "v": 1, "publicKey": "...", "privateKey": "..." }
//   push-subscription.json   { "v": 1, "subscription": { "endpoint": "...", "keys": { "p256dh": "...", "auth": "..." } } }
//
// Read-only and fail-closed toward Telegram: a missing, unreadable or invalid file gives `undefined`.
// Secret values are never logged or put in errors.
import type { Fs } from './deps.js';
import { joinPath, MAX_STORE_FILE_BYTES, STORE_FORMAT_VERSION } from './keystore.js';
import { parsePushSubscription, type PushSubscriptionJson } from './wire/push-box.js';

export const VAPID_FILE = 'vapid-keys.json';
export const PUSH_SUBSCRIPTION_FILE = 'push-subscription.json';

export interface VapidKeys {
  readonly publicKey: string;
  readonly privateKey: string;
}

export interface PushConfig {
  readonly subscription: PushSubscriptionJson;
  readonly vapid: VapidKeys;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

async function readJson(fs: Fs, path: string): Promise<unknown> {
  try {
    if (!(await fs.exists(path))) return undefined;
    const text = await fs.readFile(path, MAX_STORE_FILE_BYTES);
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return undefined;
  }
}

function nonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

/** Returns the stored subscription and VAPID keys, or `undefined` when either is missing or invalid. Never throws. */
export async function readPushConfig(fs: Fs, storeDir: string): Promise<PushConfig | undefined> {
  const vapidData = await readJson(fs, joinPath(fs, storeDir, VAPID_FILE));
  if (!isRecord(vapidData) || vapidData['v'] !== STORE_FORMAT_VERSION) return undefined;
  const { publicKey, privateKey } = vapidData;
  if (!nonEmptyString(publicKey) || !nonEmptyString(privateKey)) return undefined;

  const subData = await readJson(fs, joinPath(fs, storeDir, PUSH_SUBSCRIPTION_FILE));
  if (!isRecord(subData) || subData['v'] !== STORE_FORMAT_VERSION) return undefined;
  const raw = subData['subscription'];
  if (!isRecord(raw)) return undefined;
  const subscription = parsePushSubscription(JSON.stringify(raw));
  if (subscription === undefined || subscription === 'none') return undefined;

  return { subscription, vapid: { publicKey, privateKey } };
}
