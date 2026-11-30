// Connect offer text (one-qr-connect design, "1. Guard wire module"). Shown as one QR code by
// `ttt-pay connect` and read by the Wallet. It carries two Relay offer ids and the agent's proposed limits.
// Browser-safe and pure.
import { canonicalOrigin, didToJwk } from '@trick-or-trust/seal';
import { isOfferId, isRelayOrigin } from './relay-shapes.js';

export const MAX_CONNECT_PAYLOAD_LENGTH = 4096;
export const CONNECT_PAYLOAD_PREFIX = 'trickortrust://connect?';

export interface ConnectPayload {
  /** The agent's `did:jwk`. */
  did: string;
  /** Relay origin. */
  relay: string;
  /** Binding offer id, from `POST /v1/bindings`. */
  bindingId: string;
  /** Mandate offer id, from `POST /v1/bindings`. */
  mandateId: string;
  /** The agent's payer address: `0x` plus 40 hex digits. */
  payer: string;
  /** Counterparty, as a canonical origin. */
  counterparty: string;
  /** Maximum per payment, integer base units as decimal-digit text. */
  maxPerPayment: string;
  /** Maximum per day, integer base units as decimal-digit text. */
  maxPerDay: string;
  /** Validity in days, as decimal-digit text. */
  days: string;
  /** Push offer id (query key `pid`). Push fields are all-or-none. */
  pushId?: string;
  /** VAPID public key, base64url of a 65-byte uncompressed P-256 point (`vk`). */
  vapidKey?: string;
  /** Push secret, base64url of 32 bytes (`ps`). */
  pushSecret?: string;
}
export type ConnectPayloadError =
  | 'too_long'
  | 'unparsable'
  | 'duplicate_field'
  | 'missing_field'
  | 'bad_did'
  | 'bad_relay'
  | 'bad_id'
  | 'bad_payer'
  | 'bad_counterparty'
  | 'bad_amount'
  | 'bad_days';
export type ConnectPayloadResult =
  | { ok: true; value: ConnectPayload }
  | { ok: false; error: ConnectPayloadError };

const FIELDS = ['v', 'did', 'relay', 'bid', 'mid', 'payer', 'cp', 'maxpp', 'maxpd', 'days', 'pid', 'vk', 'ps'] as const;
const VAPID_KEY = /^[A-Za-z0-9_-]{87}$/;
const PUSH_SECRET = /^[A-Za-z0-9_-]{43}$/;
// Same pattern as the Mandate payload module (its constant is private, and that module stays unchanged).
const PAYER = /^0x[0-9a-fA-F]{40}$/;
// Canonical decimal text: no sign, no leading zeros, bounded length.
const AMOUNT = /^(0|[1-9][0-9]{0,17})$/;
const DAYS = /^(0|[1-9][0-9]{0,2})$/;
const MAX_COUNTERPARTY_LENGTH = 256;

/** Push fields are written only when all three are set. */
function pushQuery(p: ConnectPayload): string {
  if (p.pushId === undefined || p.vapidKey === undefined || p.pushSecret === undefined) return '';
  const e = encodeURIComponent;
  return `&pid=${e(p.pushId)}&vk=${e(p.vapidKey)}&ps=${e(p.pushSecret)}`;
}

/** `trickortrust://connect?v=1&did=...&relay=...&bid=...&mid=...&payer=...&cp=...&maxpp=...&maxpd=...&days=...`. */
export function encodeConnectPayload(payload: ConnectPayload): string {
  const e = encodeURIComponent;
  return (
    `${CONNECT_PAYLOAD_PREFIX}v=1&did=${e(payload.did)}&relay=${e(payload.relay)}` +
    `&bid=${e(payload.bindingId)}&mid=${e(payload.mandateId)}&payer=${e(payload.payer)}` +
    `&cp=${e(payload.counterparty)}&maxpp=${e(payload.maxPerPayment)}` +
    `&maxpd=${e(payload.maxPerDay)}&days=${e(payload.days)}` +
    pushQuery(payload)
  );
}

const fail = (error: ConnectPayloadError): ConnectPayloadResult => ({ ok: false, error });

/** Total: returns a typed error for any input and never throws. Unknown fields are ignored. */
export function decodeConnectPayload(input: unknown): ConnectPayloadResult {
  try {
    if (typeof input !== 'string') return fail('unparsable');
    if (input.length > MAX_CONNECT_PAYLOAD_LENGTH) return fail('too_long');
    if (!input.startsWith(CONNECT_PAYLOAD_PREFIX)) return fail('unparsable');
    const params = new URLSearchParams(input.slice(CONNECT_PAYLOAD_PREFIX.length));
    for (const name of FIELDS) {
      if (params.getAll(name).length > 1) return fail('duplicate_field');
    }
    const v = params.get('v');
    const did = params.get('did');
    const relay = params.get('relay');
    const bid = params.get('bid');
    const mid = params.get('mid');
    const payer = params.get('payer');
    const cp = params.get('cp');
    const maxpp = params.get('maxpp');
    const maxpd = params.get('maxpd');
    const days = params.get('days');
    if (!v || !did || !relay || !bid || !mid || !payer || !cp || !maxpp || !maxpd || !days) {
      return fail('missing_field');
    }
    if (v !== '1') return fail('unparsable');
    if (!did.startsWith('did:jwk:') || !didToJwk(did).ok) return fail('bad_did');
    if (!isRelayOrigin(relay)) return fail('bad_relay');
    if (!isOfferId(bid) || !isOfferId(mid)) return fail('bad_id');
    if (!PAYER.test(payer)) return fail('bad_payer');
    if (cp.length > MAX_COUNTERPARTY_LENGTH) return fail('bad_counterparty');
    const origin = canonicalOrigin(cp);
    if (!origin.ok || origin.value !== cp) return fail('bad_counterparty');
    if (!AMOUNT.test(maxpp) || !AMOUNT.test(maxpd)) return fail('bad_amount');
    if (!DAYS.test(days)) return fail('bad_days');
    const pid = params.get('pid');
    const vk = params.get('vk');
    const ps = params.get('ps');
    // All-or-none: a partial or malformed set drops the push fields; the payload still connects.
    const push =
      pid !== null && vk !== null && ps !== null && isOfferId(pid) && VAPID_KEY.test(vk) && PUSH_SECRET.test(ps)
        ? { pushId: pid, vapidKey: vk, pushSecret: ps }
        : {};
    return {
      ok: true,
      value: {
        did,
        relay,
        bindingId: bid,
        mandateId: mid,
        payer,
        counterparty: cp,
        maxPerPayment: maxpp,
        maxPerDay: maxpd,
        days,
        ...push,
      },
    };
  } catch {
    return fail('unparsable');
  }
}
