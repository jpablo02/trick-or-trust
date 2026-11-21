import { PERSON_VCT } from '@trick-or-trust/seal';
import type { Config } from './config.js';

export interface IssuerMetadata {
  credential_issuer: string;
  credential_endpoint: string;
  nonce_endpoint: string;
  credential_configurations_supported: {
    PersonCredential: {
      format: 'dc+sd-jwt';
      vct: string;
      proof_types_supported: {
        jwt: { proof_signing_alg_values_supported: ['ES256'] };
      };
    };
  };
}

export interface AuthServerMetadata {
  issuer: string;
  token_endpoint: string;
  'pre-authorized_grant_anonymous_access_supported': true;
}

export interface RegistryKeyDoc {
  did: string;
  jwk: { kty: unknown; crv: unknown; x: unknown; y: unknown };
}

export function issuerMetadata(baseUrl: string): IssuerMetadata {
  return {
    credential_issuer: baseUrl,
    credential_endpoint: `${baseUrl}/credential`,
    nonce_endpoint: `${baseUrl}/nonce`,
    credential_configurations_supported: {
      PersonCredential: {
        format: 'dc+sd-jwt',
        vct: PERSON_VCT,
        proof_types_supported: {
          jwt: { proof_signing_alg_values_supported: ['ES256'] },
        },
      },
    },
  };
}

export function authServerMetadata(baseUrl: string): AuthServerMetadata {
  return {
    issuer: baseUrl,
    token_endpoint: `${baseUrl}/token`,
    'pre-authorized_grant_anonymous_access_supported': true,
  };
}

/** Public document only: copies kty, crv, x, y so no private member can leak. */
export function registryKeyDoc(config: Pick<Config, 'registryDid' | 'registryPublicJwk'>): RegistryKeyDoc {
  const { kty, crv, x, y } = config.registryPublicJwk as unknown as Record<string, unknown>;
  return { did: config.registryDid, jwk: { kty, crv, x, y } };
}
