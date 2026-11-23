import { BIND_PAYLOAD_PREFIX, decodeBindPayload } from '@trick-or-trust/guard/wire';

export type ScanKind =
  | { kind: 'bind'; text: string }
  | { kind: 'bind_invalid' }
  | { kind: 'offer' };

/** Decides what a scanned or pasted text is: a Bind_Text, a broken Bind_Text, or (anything else) an offer. */
export function classifyScanned(raw: string): ScanKind {
  const text = raw.trim();
  if (!text.startsWith(BIND_PAYLOAD_PREFIX)) return { kind: 'offer' };
  return decodeBindPayload(text).ok ? { kind: 'bind', text } : { kind: 'bind_invalid' };
}
