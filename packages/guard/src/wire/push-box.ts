// Push box: the Wallet encrypts its Web Push subscription for the agent with AES-GCM.
// Browser-safe: Web Crypto only, no node:* imports. The offer id is the AAD, so a box
// cannot be replayed into another offer.

export interface PushSubscriptionJson {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export type PushBoxResult = { ok: true; value: string } | { ok: false };

type AesKey = Awaited<ReturnType<typeof globalThis.crypto.subtle.importKey>>;
const SECRET_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const BASE64URL = /^[A-Za-z0-9_-]*$/;
const P256DH_PATTERN = /^[A-Za-z0-9_-]{87}$/;
const AUTH_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export const MAX_PUSH_ENDPOINT_LENGTH = 2048;
/** Upper bound for the subscription text, so parsing never works on huge input. */
export const MAX_PUSH_SUBSCRIPTION_LENGTH = 4096;

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Strict, canonical decode: undefined for any non-base64url or non-canonical text. */
function fromBase64Url(text: string): Uint8Array | undefined {
  if (!BASE64URL.test(text) || text.length % 4 === 1) return undefined;
  try {
    const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return toBase64Url(out) === text ? out : undefined;
  } catch {
    return undefined;
  }
}

function importKey(secret: Uint8Array, usage: 'encrypt' | 'decrypt'): Promise<AesKey> {
  return globalThis.crypto.subtle.importKey('raw', secret, { name: 'AES-GCM' }, false, [usage]);
}

/** Encrypts `plaintext` as base64url(iv[12] || ciphertext+tag). Throws on a secret that is not 32 bytes. */
export async function encryptPushBox(secret: Uint8Array, offerId: string, plaintext: string): Promise<string> {
  if (secret.length !== SECRET_BYTES) throw new Error('push secret must be 32 bytes');
  const key = await importKey(secret, 'encrypt');
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv, additionalData: new TextEncoder().encode(offerId) },
    key,
    new TextEncoder().encode(plaintext),
  );
  const out = new Uint8Array(IV_BYTES + sealed.byteLength);
  out.set(iv, 0);
  out.set(new Uint8Array(sealed), IV_BYTES);
  return toBase64Url(out);
}

/** Decrypts a push box. Never throws: any failure returns `{ ok: false }`. */
export async function decryptPushBox(secret: Uint8Array, offerId: string, box: string): Promise<PushBoxResult> {
  try {
    if (!(secret instanceof Uint8Array) || secret.length !== SECRET_BYTES) return { ok: false };
    if (typeof offerId !== 'string' || typeof box !== 'string') return { ok: false };
    const bytes = fromBase64Url(box);
    if (bytes === undefined || bytes.length < IV_BYTES + TAG_BYTES) return { ok: false };
    const key = await importKey(secret, 'decrypt');
    const plain = await globalThis.crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: bytes.slice(0, IV_BYTES),
        additionalData: new TextEncoder().encode(offerId),
      },
      key,
      bytes.slice(IV_BYTES),
    );
    return { ok: true, value: new TextDecoder('utf-8', { fatal: true }).decode(plain) };
  } catch {
    return { ok: false };
  }
}

function validEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length === 0 || endpoint.length > MAX_PUSH_ENDPOINT_LENGTH) {
    return false;
  }
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && url.username === '' && url.password === '' && url.hostname !== '';
  } catch {
    return false;
  }
}

/**
 * Parses the decrypted push box text. `'none'` (exact) means the Owner has no alerts.
 * Returns only the three known values; anything else is `undefined`. Never throws.
 */
export function parsePushSubscription(text: string): PushSubscriptionJson | 'none' | undefined {
  if (typeof text !== 'string') return undefined;
  if (text === 'none') return 'none';
  if (text.length > MAX_PUSH_SUBSCRIPTION_LENGTH) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const { endpoint, keys } = parsed as Record<string, unknown>;
  if (!validEndpoint(endpoint)) return undefined;
  if (typeof keys !== 'object' || keys === null || Array.isArray(keys)) return undefined;
  const { p256dh, auth } = keys as Record<string, unknown>;
  if (typeof p256dh !== 'string' || !P256DH_PATTERN.test(p256dh)) return undefined;
  if (typeof auth !== 'string' || !AUTH_PATTERN.test(auth)) return undefined;
  return { endpoint, keys: { p256dh, auth } };
}
