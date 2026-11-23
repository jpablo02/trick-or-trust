import { didToJwk } from '@trick-or-trust/seal';
import { isOfferId, isRelayOrigin } from './relay-shapes.js';

export const MAX_BIND_PAYLOAD_LENGTH = 4096;
export const BIND_PAYLOAD_PREFIX = 'trickortrust://bind?';
const PREFIX = BIND_PAYLOAD_PREFIX;

export interface BindPayload {
  did: string;
  relay: string;
  id: string;
}

export type BindPayloadError =
  | 'too_long'
  | 'unparsable'
  | 'missing_field'
  | 'bad_did'
  | 'bad_relay'
  | 'bad_id';

export type BindPayloadResult =
  | { ok: true; value: BindPayload }
  | { ok: false; error: BindPayloadError };

/** `trickortrust://bind?v=1&did=...&relay=...&id=...`, every value percent-encoded. */
export function encodeBindPayload(payload: BindPayload): string {
  return (
    `${PREFIX}v=1&did=${encodeURIComponent(payload.did)}` +
    `&relay=${encodeURIComponent(payload.relay)}&id=${encodeURIComponent(payload.id)}`
  );
}

const fail = (error: BindPayloadError): BindPayloadResult => ({ ok: false, error });

/** Total: returns a typed error for any input and never throws. */
export function decodeBindPayload(input: unknown): BindPayloadResult {
  try {
    if (typeof input !== 'string') return fail('unparsable');
    if (input.length > MAX_BIND_PAYLOAD_LENGTH) return fail('too_long');
    if (!input.startsWith(PREFIX)) return fail('unparsable');

    const params = new URLSearchParams(input.slice(PREFIX.length));
    for (const name of ['v', 'did', 'relay', 'id']) {
      if (params.getAll(name).length > 1) return fail('unparsable');
    }
    if (params.get('v') !== '1') return fail('unparsable');

    const did = params.get('did');
    const relay = params.get('relay');
    const id = params.get('id');
    if (!did || !relay || !id) return fail('missing_field');

    if (!didToJwk(did).ok) return fail('bad_did');
    if (!isRelayOrigin(relay)) return fail('bad_relay');
    if (!isOfferId(id)) return fail('bad_id');
    return { ok: true, value: { did, relay, id } };
  } catch {
    return fail('unparsable');
  }
}
