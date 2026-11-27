// Mandate offer text (agent-payments design, Decision 3 and "2. Guard changes"). Shown as a QR code by
// `ttt-pay mandate receive` and read by the Wallet. Its own prefix keeps an older Wallet from taking it for
// a binding offer. Browser-safe and pure.
import { didToJwk } from '@trick-or-trust/seal';
import { isOfferId, isRelayOrigin } from './relay-shapes.js';

export const MAX_MANDATE_PAYLOAD_LENGTH = 4096;
export const MANDATE_PAYLOAD_PREFIX = 'trickortrust://mandate?';

export interface MandatePayload {
  /** The agent's `did:jwk`. */
  did: string;
  /** Relay origin. */
  relay: string;
  /** Offer id returned by `POST /v1/bindings`. */
  id: string;
  /** The agent's Payer_Address: `0x` plus 40 hex digits. */
  payer: string;
}
export type MandatePayloadError =
  | 'too_long'
  | 'unparsable'
  | 'duplicate_field'
  | 'missing_field'
  | 'bad_did'
  | 'bad_relay'
  | 'bad_id'
  | 'bad_payer';
export type MandatePayloadResult =
  | { ok: true; value: MandatePayload }
  | { ok: false; error: MandatePayloadError };

const FIELDS = ['v', 'did', 'relay', 'id', 'payer'] as const;
const PAYER = /^0x[0-9a-fA-F]{40}$/;

/** `trickortrust://mandate?v=1&did=...&relay=...&id=...&payer=...`, every value percent-encoded. */
export function encodeMandatePayload(payload: MandatePayload): string {
  return (
    `${MANDATE_PAYLOAD_PREFIX}v=1&did=${encodeURIComponent(payload.did)}` +
    `&relay=${encodeURIComponent(payload.relay)}&id=${encodeURIComponent(payload.id)}` +
    `&payer=${encodeURIComponent(payload.payer)}`
  );
}

const fail = (error: MandatePayloadError): MandatePayloadResult => ({ ok: false, error });

/** Total: returns a typed error for any input and never throws. Unknown fields are rejected. */
export function decodeMandatePayload(input: unknown): MandatePayloadResult {
  try {
    if (typeof input !== 'string') return fail('unparsable');
    if (input.length > MAX_MANDATE_PAYLOAD_LENGTH) return fail('too_long');
    if (!input.startsWith(MANDATE_PAYLOAD_PREFIX)) return fail('unparsable');
    const params = new URLSearchParams(input.slice(MANDATE_PAYLOAD_PREFIX.length));
    for (const name of params.keys()) {
      if (!(FIELDS as readonly string[]).includes(name)) return fail('unparsable');
    }
    for (const name of FIELDS) {
      if (params.getAll(name).length > 1) return fail('duplicate_field');
    }
    const v = params.get('v');
    const did = params.get('did');
    const relay = params.get('relay');
    const id = params.get('id');
    const payer = params.get('payer');
    if (!v || !did || !relay || !id || !payer) return fail('missing_field');
    if (v !== '1') return fail('unparsable');
    if (!did.startsWith('did:jwk:') || !didToJwk(did).ok) return fail('bad_did');
    if (!isRelayOrigin(relay)) return fail('bad_relay');
    if (!isOfferId(id)) return fail('bad_id');
    if (!PAYER.test(payer)) return fail('bad_payer');
    return { ok: true, value: { did, relay, id, payer } };
  } catch {
    return fail('unparsable');
  }
}
