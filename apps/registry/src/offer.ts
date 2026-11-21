import type { Result } from '@trick-or-trust/seal';

const PRE_AUTH_GRANT = 'urn:ietf:params:oauth:grant-type:pre-authorized_code';
const LINK_PREFIX = 'openid-credential-offer://?credential_offer=';

export interface CredentialOffer {
  credential_issuer: string;
  credential_configuration_ids: ['PersonCredential'];
  grants: {
    'urn:ietf:params:oauth:grant-type:pre-authorized_code': { 'pre-authorized_code': string };
  };
}

export function buildOffer(baseUrl: string, code: string): CredentialOffer {
  return {
    credential_issuer: baseUrl,
    credential_configuration_ids: ['PersonCredential'],
    grants: { [PRE_AUTH_GRANT]: { 'pre-authorized_code': code } },
  };
}

export function offerLink(offer: CredentialOffer): string {
  return `${LINK_PREFIX}${encodeURIComponent(JSON.stringify(offer))}`;
}

const invalid = { ok: false, reason: 'invalid_input' } as const;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function parseOfferLink(link: string): Result<CredentialOffer> {
  try {
    if (typeof link !== 'string' || !link.startsWith(LINK_PREFIX)) return invalid;
    const raw: unknown = JSON.parse(decodeURIComponent(link.slice(LINK_PREFIX.length)));
    if (!isRecord(raw)) return invalid;
    const { credential_issuer: issuer, credential_configuration_ids: ids, grants } = raw;
    if (typeof issuer !== 'string') return invalid;
    if (!Array.isArray(ids) || ids.length !== 1 || ids[0] !== 'PersonCredential') return invalid;
    if (!isRecord(grants)) return invalid;
    const grant = grants[PRE_AUTH_GRANT];
    if (!isRecord(grant)) return invalid;
    const code = grant['pre-authorized_code'];
    if (typeof code !== 'string') return invalid;
    return { ok: true, value: buildOffer(issuer, code) };
  } catch {
    return invalid;
  }
}
