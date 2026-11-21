/**
 * Credential offer parser and printer (Requirements 5.3 to 5.9). Pure, never throws.
 */

export const OFFER_SCHEME = 'openid-credential-offer://';
export const MAX_OFFER_LENGTH = 8192;
export const PRE_AUTHORIZED_GRANT = 'urn:ietf:params:oauth:grant-type:pre-authorized_code';

export interface CredentialOffer {
  credential_issuer: string;
  credential_configuration_ids: ['PersonCredential'];
  grants: { 'urn:ietf:params:oauth:grant-type:pre-authorized_code': { 'pre-authorized_code': string } };
}

export type OfferErrorCode = 'too_long' | 'malformed' | 'unsupported_grant' | 'unsupported_configuration' | 'issuer_not_allowed';

export interface OfferError {
  code: OfferErrorCode;
  /** Set for `issuer_not_allowed`: the origin to show to the Owner. */
  issuer?: string;
}

export type OfferResult<T> = { ok: true; value: T } | { ok: false; error: OfferError };

const fail = (code: OfferErrorCode, issuer?: string): { ok: false; error: OfferError } => ({
  ok: false,
  error: issuer === undefined ? { code } : { code, issuer },
});

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function extractJson(input: string): string | undefined {
  const trimmed = input.trim();
  if (trimmed.startsWith('{')) return trimmed;
  if (!trimmed.toLowerCase().startsWith(OFFER_SCHEME)) return undefined;
  const rest = trimmed.slice(OFFER_SCHEME.length);
  if (!rest.startsWith('?') || rest.includes('#')) return undefined;
  const params = new URLSearchParams(rest.slice(1));
  const values = params.getAll('credential_offer');
  if (values.length !== 1 || params.has('credential_offer_uri')) return undefined;
  return values[0];
}

/** Parses an offer link or raw JSON. Rejects input over 8,192 characters before parsing. */
export function parseOffer(input: string): OfferResult<CredentialOffer> {
  try {
    if (typeof input !== 'string') return fail('malformed');
    if (input.length > MAX_OFFER_LENGTH) return fail('too_long');

    const json = extractJson(input);
    if (json === undefined) return fail('malformed');
    const data: unknown = JSON.parse(json);
    if (!isRecord(data)) return fail('malformed');

    const issuer = data['credential_issuer'];
    if (typeof issuer !== 'string' || issuer === '') return fail('malformed');

    const ids = data['credential_configuration_ids'];
    if (!Array.isArray(ids) || ids.length === 0 || ids.some((id) => typeof id !== 'string')) {
      return fail('malformed');
    }
    if (ids.length !== 1 || ids[0] !== 'PersonCredential') return fail('unsupported_configuration');

    const grants = data['grants'];
    if (!isRecord(grants)) return fail('unsupported_grant');
    const grant = Object.prototype.hasOwnProperty.call(grants, PRE_AUTHORIZED_GRANT)
      ? grants[PRE_AUTHORIZED_GRANT]
      : undefined;
    if (!isRecord(grant)) return fail('unsupported_grant');
    const code = grant['pre-authorized_code'];
    if (typeof code !== 'string' || code === '') return fail('unsupported_grant');

    return {
      ok: true,
      value: {
        credential_issuer: issuer,
        credential_configuration_ids: ['PersonCredential'],
        grants: { [PRE_AUTHORIZED_GRANT]: { 'pre-authorized_code': code } },
      },
    };
  } catch {
    return fail('malformed');
  }
}

/** Serializes an offer to `openid-credential-offer://?credential_offer=<url-encoded JSON>`. */
export function printOffer(offer: CredentialOffer): string {
  const canonical: CredentialOffer = {
    credential_issuer: offer.credential_issuer,
    credential_configuration_ids: ['PersonCredential'],
    grants: {
      [PRE_AUTHORIZED_GRANT]: {
        'pre-authorized_code': offer.grants[PRE_AUTHORIZED_GRANT]['pre-authorized_code'],
      },
    },
  };
  return `${OFFER_SCHEME}?credential_offer=${encodeURIComponent(JSON.stringify(canonical))}`;
}

/**
 * Rejects an offer whose `credential_issuer` origin is not in the Configured_Hosts.
 * Runs before any network request (Requirement 5.9). Fails closed.
 */
export function checkOfferIssuer(
  offer: CredentialOffer,
  hosts: ReadonlySet<string>,
): OfferResult<CredentialOffer> {
  let origin: string;
  try {
    const url = new URL(offer.credential_issuer);
    origin = url.origin;
    if (origin === 'null') return fail('issuer_not_allowed', offer.credential_issuer);
  } catch {
    return fail('issuer_not_allowed', offer.credential_issuer);
  }
  return hosts.has(origin) ? { ok: true, value: offer } : fail('issuer_not_allowed', origin);
}
