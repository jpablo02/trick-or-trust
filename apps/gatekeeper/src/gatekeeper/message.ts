/**
 * Parsers for the two request headers of a paid retry. Both are total: for any
 * input they return a parsed value or `bad_message` and never throw.
 *
 *   TTT-Chain:    v=1; nonce=<nonce>; person=<token>; binding=<token>; agent=<token>
 *   TTT-Approval: v=1; challenge=<base64url JSON {nonce,audience,purpose}>; answer=<compact JWS>
 *
 * Pure: no I/O, no clock. The approval header carries no expiry; the Gatekeeper
 * never reads one from the agent.
 */

export const MAX_CHAIN_BYTES = 6144;
export const MAX_APPROVAL_BYTES = 3072;

const MAX_NONCE_CHARS = 64;
const MAX_AUDIENCE_CHARS = 256;
const MAX_PURPOSE_CHARS = 256;

const NONCE_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TOKEN_RE = /^[A-Za-z0-9\-_.~]+$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const COMPACT_JWS_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

export interface ParsedChain {
  readonly nonce: string;
  readonly person: string;
  readonly binding: string;
  readonly agent: string;
}

export interface ApprovalChallenge {
  readonly nonce: string;
  readonly audience: string;
  readonly purpose: string;
}

export interface ParsedApproval {
  readonly challenge: ApprovalChallenge;
  /** The compact JWS the Owner signed. */
  readonly answer: string;
}

export type ParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: 'bad_message' };

const BAD: { readonly ok: false; readonly code: 'bad_message' } = { ok: false, code: 'bad_message' };

/**
 * Splits `k1=v1; k2=v2` into values, requiring exactly the given keys in order.
 * Values may contain `=` (base64url does not, but a token never needs it) only
 * after the first one; the first `=` separates key and value.
 */
function splitFields(value: string, keys: readonly string[]): string[] | undefined {
  const parts = value.split('; ');
  if (parts.length !== keys.length) return undefined;
  const out: string[] = [];
  for (let i = 0; i < keys.length; i++) {
    const part = parts[i] as string;
    const key = keys[i] as string;
    if (!part.startsWith(`${key}=`)) return undefined;
    out.push(part.slice(key.length + 1));
  }
  return out;
}

function withinBytes(value: string, max: number): boolean {
  // Header values are ASCII; any longer UTF-16 length is also too many bytes.
  return value.length <= max && Buffer.byteLength(value, 'utf8') <= max;
}

export function parseChainHeader(input: unknown): ParseResult<ParsedChain> {
  try {
    if (typeof input !== 'string' || !withinBytes(input, MAX_CHAIN_BYTES)) return BAD;
    const fields = splitFields(input, ['v', 'nonce', 'person', 'binding', 'agent']);
    if (fields === undefined) return BAD;
    const [v, nonce, person, binding, agent] = fields as [string, string, string, string, string];
    if (v !== '1') return BAD;
    if (!NONCE_RE.test(nonce)) return BAD;
    if (!TOKEN_RE.test(person) || !TOKEN_RE.test(binding) || !TOKEN_RE.test(agent)) return BAD;
    return { ok: true, value: { nonce, person, binding, agent } };
  } catch {
    return BAD;
  }
}

function decodeApprovalChallenge(encoded: string): ApprovalChallenge | undefined {
  if (!BASE64URL_RE.test(encoded) || encoded.length % 4 === 1) return undefined;
  const bytes = Buffer.from(encoded, 'base64url');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const json: unknown = JSON.parse(text);
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return undefined;
  const keys = Object.keys(json).sort();
  if (keys.length !== 3 || keys[0] !== 'audience' || keys[1] !== 'nonce' || keys[2] !== 'purpose') {
    return undefined;
  }
  const rec = json as Record<string, unknown>;
  const { nonce, audience, purpose } = rec;
  if (typeof nonce !== 'string' || typeof audience !== 'string' || typeof purpose !== 'string') {
    return undefined;
  }
  if (nonce.length < 1 || nonce.length > MAX_NONCE_CHARS) return undefined;
  if (audience.length < 1 || audience.length > MAX_AUDIENCE_CHARS) return undefined;
  if (purpose.length < 1 || purpose.length > MAX_PURPOSE_CHARS) return undefined;
  return { nonce, audience, purpose };
}

export function parseApprovalHeader(input: unknown): ParseResult<ParsedApproval> {
  try {
    if (typeof input !== 'string' || !withinBytes(input, MAX_APPROVAL_BYTES)) return BAD;
    const fields = splitFields(input, ['v', 'challenge', 'answer']);
    if (fields === undefined) return BAD;
    const [v, encoded, answer] = fields as [string, string, string];
    if (v !== '1') return BAD;
    if (!COMPACT_JWS_RE.test(answer)) return BAD;
    const challenge = decodeApprovalChallenge(encoded);
    if (challenge === undefined) return BAD;
    return { ok: true, value: { challenge, answer } };
  } catch {
    return BAD;
  }
}

/** Builds a `TTT-Approval` header value (used by tests and by callers that need the exact grammar). */
export function encodeApprovalChallenge(challenge: ApprovalChallenge): string {
  const { nonce, audience, purpose } = challenge;
  return Buffer.from(JSON.stringify({ nonce, audience, purpose }), 'utf8').toString('base64url');
}
