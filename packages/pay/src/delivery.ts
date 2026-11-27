// What the Relay hands to `ttt-pay mandate receive` and what `mandate import` reads (gatekeeper spec, Requirements 16.2, 16.5
// to 16.7): the Delivery_Envelope `{"v":1,"mandate":"...","person":"..."}` (at most 6144 bytes) or a plain mandate credential.
// Everything here is pure and total.
import { isCredentialText } from './mandate-store.js';
import { didToJwk, jwkToDid, verifyPersonPresentation, type PublicJwk, type RevocationList } from '@trick-or-trust/seal';

export const MAX_ENVELOPE_BYTES = 6144;
export const ENVELOPE_VERSION = 1;

export type ParsedDelivery =
  | { readonly kind: 'plain'; readonly mandate: string }
  | { readonly kind: 'envelope'; readonly mandate: string; readonly person: string | undefined }
  | { readonly kind: 'invalid' };

const INVALID: ParsedDelivery = { kind: 'invalid' };

/**
 * Total for any input. A plain credential is returned as it is. An envelope has exactly the keys `v` (1), `mandate` (a
 * credential) and optionally `person` (a string, which is checked later and may fail without stopping the mandate).
 */
export function parseDelivery(input: unknown): ParsedDelivery {
  try {
    if (typeof input !== 'string') return INVALID;
    const text = input.replace(/^\uFEFF/, '').trim();
    if (text.startsWith('{')) {
      if (Buffer.byteLength(text, 'utf8') > MAX_ENVELOPE_BYTES) return INVALID;
      const data: unknown = JSON.parse(text);
      if (typeof data !== 'object' || data === null || Array.isArray(data)) return INVALID;
      const record = data as Record<string, unknown>;
      const keys = Object.keys(record);
      const hasPerson = keys.includes('person');
      if (keys.length !== (hasPerson ? 3 : 2) || !keys.includes('v') || !keys.includes('mandate')) return INVALID;
      const mandate = record['mandate'];
      const person = record['person'];
      if (record['v'] !== ENVELOPE_VERSION || !isCredentialText(mandate)) return INVALID;
      if (hasPerson && typeof person !== 'string') return INVALID;
      return { kind: 'envelope', mandate, person: hasPerson ? (person as string) : undefined };
    }
    return isCredentialText(text) ? { kind: 'plain', mandate: text } : INVALID;
  } catch {
    return INVALID;
  }
}

/** The name of a failed person check. Fixed words only. */
export type PersonCheck =
  | 'registry'
  | 'format'
  | 'signature'
  | 'issuer'
  | 'expiry'
  | 'revocation_list'
  | 'revoked'
  | 'subject'
  | 'verification';

export type CheckedPerson = { readonly ok: true } | { readonly ok: false; readonly check: PersonCheck };

export interface CheckPersonInput {
  readonly presentation: string;
  /** `TTT_REGISTRY_DID`. Without it nothing can be verified. */
  readonly registryDid: string | undefined;
  /** `undefined` when the revocation list could not be read. */
  readonly revocations: RevocationList | undefined;
  /** Epoch milliseconds from the injected clock. */
  readonly now: number;
  /** The Owner_Key: the issuer of the agent's binding. */
  readonly ownerKey: PublicJwk;
}

const FAILED_BY_SEAL: Readonly<Record<string, PersonCheck>> = {
  invalid_input: 'format',
  invalid_signature: 'signature',
  untrusted_issuer: 'issuer',
  expired: 'expiry',
  revocation_unavailable: 'revocation_list',
  revoked: 'revoked',
};

/**
 * Seal `verifyPersonPresentation` against the Registry key and issuer from `TTT_REGISTRY_DID`, the clock and the
 * revocation list, then the credential subject must be the issuer of the agent's binding. Never throws.
 */
export async function checkPerson(input: CheckPersonInput): Promise<CheckedPerson> {
  try {
    if (input.registryDid === undefined) return { ok: false, check: 'registry' };
    if (!isCredentialText(input.presentation)) return { ok: false, check: 'format' };
    const registryKey = didToJwk(input.registryDid);
    if (!registryKey.ok) return { ok: false, check: 'registry' };
    if (input.revocations === undefined) return { ok: false, check: 'revocation_list' };
    const verified = await verifyPersonPresentation(
      { presentation: input.presentation, registryKey: registryKey.value, registryIssuer: input.registryDid, revocations: input.revocations },
      { clock: () => input.now },
    );
    if (!verified.ok) return { ok: false, check: FAILED_BY_SEAL[verified.reason] ?? 'verification' };
    const ownerDid = jwkToDid(input.ownerKey);
    if (!ownerDid.ok || verified.value.claims.sub !== ownerDid.value) return { ok: false, check: 'subject' };
    return { ok: true };
  } catch {
    return { ok: false, check: 'verification' };
  }
}
