// Versioned `agent-key.json` parser and printer (pure; the caller limits the text size).
//
//   V1: { "v": 1, "privateJwk": { kty, crv, x, y, d } }
//   V2: { "v": 2, "protection": "dpapi", "did", "publicJwk", "blob" }   (blob = base64 DPAPI blob)
import { isPublicJwk, jwkToDid, type Did, type PublicJwk } from '@trick-or-trust/seal';

export interface KeyFileV1 {
  readonly v: 1;
  readonly privateJwk: PublicJwk & { readonly d: string };
}

export interface KeyFileV2 {
  readonly v: 2;
  readonly protection: 'dpapi';
  readonly did: Did;
  readonly publicJwk: PublicJwk;
  readonly blob: string;
}

export type KeyFile = KeyFileV1 | KeyFileV2;

export type ParseKey =
  | { readonly ok: true; readonly value: KeyFile }
  | { readonly ok: false; readonly reason: 'malformed' };

const MALFORMED: ParseKey = { ok: false, reason: 'malformed' };
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return undefined;
  }
}

function pickPublic(o: Record<string, unknown>): PublicJwk | undefined {
  const candidate = { kty: o['kty'], crv: o['crv'], x: o['x'], y: o['y'] };
  return isPublicJwk(candidate) ? candidate : undefined;
}

function parseV1(data: Record<string, unknown>): ParseKey {
  const jwk = data['privateJwk'];
  if (!isRecord(jwk)) return MALFORMED;
  const d = jwk['d'];
  const pub = pickPublic(jwk);
  if (pub === undefined || typeof d !== 'string' || d.length === 0) return MALFORMED;
  return { ok: true, value: { v: 1, privateJwk: { ...pub, d } } };
}

function parseV2(data: Record<string, unknown>): ParseKey {
  const { protection, did, publicJwk, blob } = data;
  if (protection !== 'dpapi' || typeof did !== 'string' || !isRecord(publicJwk)) return MALFORMED;
  if (typeof blob !== 'string' || blob.length === 0 || !BASE64.test(blob)) return MALFORMED;
  const pub = pickPublic(publicJwk);
  if (pub === undefined) return MALFORMED;
  const derived = jwkToDid(pub);
  if (!derived.ok || derived.value !== did) return MALFORMED;
  return { ok: true, value: { v: 2, protection: 'dpapi', did: derived.value, publicJwk: pub, blob } };
}

/** Total: returns `malformed` for any text that is not a valid V1 or V2 key file. Strips a BOM. */
export function parseKeyFile(text: string): ParseKey {
  const data = typeof text === 'string' ? parseJson(text) : undefined;
  if (!isRecord(data)) return MALFORMED;
  if (data['v'] === 1) return parseV1(data);
  if (data['v'] === 2) return parseV2(data);
  return MALFORMED;
}

export function printKeyFileV1(k: KeyFileV1): string {
  const { kty, crv, x, y, d } = k.privateJwk;
  return `${JSON.stringify({ v: 1, privateJwk: { kty, crv, x, y, d } })}\n`;
}

export function printKeyFileV2(k: KeyFileV2): string {
  const { kty, crv, x, y } = k.publicJwk;
  const out = { v: 2, protection: k.protection, did: k.did, publicJwk: { kty, crv, x, y }, blob: k.blob };
  return `${JSON.stringify(out)}\n`;
}
