import type { Context, Handler } from 'hono';
import { PERSON_VCT, issuePersonCredential } from '@trick-or-trust/seal';
import type { NonceStore, SealContext } from '@trick-or-trust/seal';
import { CREDENTIAL_TTL_MS, NONCE_TTL_MS } from './constants.js';
import type { Deps } from './deps.js';
import { OAuthError, randomToken } from './errors.js';
import { verifyProofJwt } from './proof.js';

type RouteFn = (method: 'GET' | 'POST', path: string, handler: Handler) => void;

export const PERSON_CONFIGURATION_ID = 'PersonCredential';
export const PERSON_FORMAT = 'dc+sd-jwt';

/** Fail-closed adapter: the Registry never verifies presentations, so any call is a bug. */
const unusedNonceStore: NonceStore = {
  consume: () => Promise.reject(new Error('nonce store is not available at the Registry')),
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Returns the token of an `Authorization: Bearer <token>` header, or undefined. */
export function parseBearer(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const match = /^Bearer ([^\s]+)$/i.exec(header.trim());
  return match?.[1];
}

async function readJsonObject(c: Context): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await c.req.text());
    if (isRecord(value)) return value;
  } catch {
    // fall through
  }
  throw new OAuthError('invalid_request', 'Send a JSON credential request.');
}

function isPersonConfiguration(body: Record<string, unknown>): boolean {
  if (body['credential_configuration_id'] === PERSON_CONFIGURATION_ID) return true;
  return body['format'] === PERSON_FORMAT && body['vct'] === PERSON_VCT;
}

/** `proof.jwt` (with proof_type jwt) or the first entry of `proofs.jwt`. */
function extractProof(body: Record<string, unknown>): unknown {
  const proof = body['proof'];
  if (isRecord(proof) && (proof['proof_type'] === undefined || proof['proof_type'] === 'jwt')) {
    if (proof['jwt'] !== undefined) return proof['jwt'];
  }
  const proofs = body['proofs'];
  if (isRecord(proofs) && Array.isArray(proofs['jwt'])) return proofs['jwt'][0];
  return undefined;
}

export function registerCredentialRoute(route: RouteFn, deps: Deps): void {
  const { clock, random, store, config } = deps;
  // Full SealContext (declared as a variable: the issuer only reads `clock`).
  const sealContext: SealContext = { clock, nonceStore: unusedNonceStore };

  route('POST', '/credential', async (c) => {
    c.header('Cache-Control', 'no-store');
    c.header('Pragma', 'no-cache');

    const token = parseBearer(c.req.header('authorization'));
    if (token === undefined) {
      throw new OAuthError('invalid_token', 'A Bearer access token is required.');
    }
    const body = await readJsonObject(c);

    try {
      const grant = await store.getAccessGrant(token);
      if (grant === undefined) {
        throw new OAuthError('invalid_token', 'The access token is unknown, used or expired.');
      }
      if (!isPersonConfiguration(body)) {
        throw new OAuthError('unsupported_credential_type', 'Only PersonCredential (dc+sd-jwt) is supported.');
      }

      const now = clock();
      const verified = await verifyProofJwt(extractProof(body), { issuer: config.baseUrl, now });
      if (!verified.ok) {
        throw new OAuthError('invalid_proof', 'The proof JWT is missing or invalid.');
      }

      if (!(await store.consumeNonce(verified.value.nonce))) {
        const fresh = randomToken(random);
        try {
          await store.putNonce({ nonce: fresh, expiresAt: clock() + NONCE_TTL_MS });
        } catch {
          throw new OAuthError('temporarily_unavailable', 'The service is busy. Try again later.');
        }
        throw new OAuthError('invalid_nonce', 'The proof nonce is unknown, used or expired. Retry with c_nonce.', {
          c_nonce: fresh,
          c_nonce_expires_in: NONCE_TTL_MS / 1000,
        });
      }

      if (!(await store.consumeAccessGrant(token))) {
        throw new OAuthError('invalid_token', 'The access token is unknown, used or expired.');
      }

      const issued = await issuePersonCredential(
        {
          registryKey: config.registryKey,
          ownerDid: verified.value.subject,
          claims: { name: grant.name },
          expiresAt: now + CREDENTIAL_TTL_MS,
        },
        sealContext,
      );
      if (!issued.ok) {
        if (issued.reason === 'invalid_input' || issued.reason === 'invalid_expiry') {
          throw new OAuthError('invalid_request', `The Seal rejected the request: ${issued.reason}.`);
        }
        throw new OAuthError('server_error', `The Seal could not issue the credential: ${issued.reason}.`);
      }

      const credential = issued.value.credential;
      return c.json({ credential, credentials: [{ credential }] }, 200);
    } catch (err) {
      if (err instanceof OAuthError) throw err;
      throw new OAuthError('server_error', 'Internal server error.');
    }
  });
}
