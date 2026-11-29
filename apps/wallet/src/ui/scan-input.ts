import {
  BIND_PAYLOAD_PREFIX,
  CONNECT_PAYLOAD_PREFIX,
  MANDATE_PAYLOAD_PREFIX,
  decodeBindPayload,
  decodeConnectPayload,
  decodeMandatePayload,
} from '@trick-or-trust/guard/wire';
export type ScanKind =
  | { kind: 'bind'; text: string }
  | { kind: 'bind_invalid' }
  | { kind: 'mandate'; text: string }
  | { kind: 'mandate_invalid' }
  | { kind: 'connect'; text: string }
  | { kind: 'connect_invalid' }
  | { kind: 'offer' };
/**
 * Decides what a scanned or pasted text is: a Bind_Text, a Mandate_Text, a Connect_Payload, a broken
 * one of those, or (anything else) a credential offer.
 */
export function classifyScanned(raw: string): ScanKind {
  const text = raw.trim();
  if (text.startsWith(CONNECT_PAYLOAD_PREFIX)) {
    return decodeConnectPayload(text).ok ? { kind: 'connect', text } : { kind: 'connect_invalid' };
  }
  if (text.startsWith(MANDATE_PAYLOAD_PREFIX)) {
    return decodeMandatePayload(text).ok ? { kind: 'mandate', text } : { kind: 'mandate_invalid' };
  }
  if (!text.startsWith(BIND_PAYLOAD_PREFIX)) return { kind: 'offer' };
  return decodeBindPayload(text).ok ? { kind: 'bind', text } : { kind: 'bind_invalid' };
}
