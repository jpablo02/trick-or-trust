/**
 * Reads payer, value and `to` from the exact EVM (EIP-3009) x402 payload, the
 * inner `payload` of a PaymentPayload for the `exact` scheme:
 * `{ signature, authorization: { from, to, value, validAfter, validBefore, nonce } }`.
 *
 * Total: returns facts or `payload_unreadable`, never throws. The payer is read
 * only from `authorization.from`.
 */

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const VALUE_RE = /^(0|[1-9][0-9]{0,77})$/;
const UINT_STRING_RE = /^(0|[1-9][0-9]{0,77})$/;
const BYTES32_RE = /^0x[0-9a-fA-F]{64}$/;

export interface PayloadFacts {
  /** `authorization.from`, as sent. */
  readonly payer: string;
  /** `authorization.value`, a decimal string in base units. */
  readonly value: string;
  /** `authorization.to`, as sent. */
  readonly to: string;
}

export type PayloadResult =
  | { readonly ok: true; readonly value: PayloadFacts }
  | { readonly ok: false; readonly code: 'payload_unreadable' };

const BAD: PayloadResult = { ok: false, code: 'payload_unreadable' };

function ownString(rec: object, key: string): string | undefined {
  if (!Object.prototype.hasOwnProperty.call(rec, key)) return undefined;
  const v = (rec as Record<string, unknown>)[key];
  return typeof v === 'string' ? v : undefined;
}

function ownObject(rec: object, key: string): object | undefined {
  if (!Object.prototype.hasOwnProperty.call(rec, key)) return undefined;
  const v = (rec as Record<string, unknown>)[key];
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? v : undefined;
}

export function readPayloadFacts(payload: unknown): PayloadResult {
  try {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return BAD;
    if (ownString(payload, 'signature') === undefined) return BAD;
    const auth = ownObject(payload, 'authorization');
    if (auth === undefined) return BAD;
    const from = ownString(auth, 'from');
    const to = ownString(auth, 'to');
    const value = ownString(auth, 'value');
    const validAfter = ownString(auth, 'validAfter');
    const validBefore = ownString(auth, 'validBefore');
    const nonce = ownString(auth, 'nonce');
    if (from === undefined || to === undefined || value === undefined) return BAD;
    if (validAfter === undefined || validBefore === undefined || nonce === undefined) return BAD;
    if (!ADDRESS_RE.test(from) || !ADDRESS_RE.test(to)) return BAD;
    if (!VALUE_RE.test(value)) return BAD;
    if (!UINT_STRING_RE.test(validAfter) || !UINT_STRING_RE.test(validBefore)) return BAD;
    if (!BYTES32_RE.test(nonce)) return BAD;
    return { ok: true, value: { payer: from, value, to } };
  } catch {
    return BAD;
  }
}
