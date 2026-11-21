import type { Context, Handler } from 'hono';
import { ACCESS_TTL_MS, NONCE_TTL_MS } from './constants.js';
import type { Deps } from './deps.js';
import { OAuthError, randomToken } from './errors.js';

export const PRE_AUTH_GRANT = 'urn:ietf:params:oauth:grant-type:pre-authorized_code';

type RouteFn = (method: 'GET' | 'POST', path: string, handler: Handler) => void;

/** Parses a JSON or form-encoded body into string values. Throws invalid_request on any failure. */
async function parseBody(c: Context): Promise<Record<string, unknown>> {
  const type = (c.req.header('content-type') ?? '').toLowerCase();
  try {
    if (type.includes('application/json')) {
      const value: unknown = await c.req.json();
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('not an object');
      }
      return value as Record<string, unknown>;
    }
    if (type.includes('application/x-www-form-urlencoded')) {
      const params = new URLSearchParams(await c.req.text());
      const out: Record<string, unknown> = {};
      for (const [k, v] of params) {
        if (Object.prototype.hasOwnProperty.call(out, k)) throw new Error('duplicate parameter');
        out[k] = v;
      }
      return out;
    }
  } catch {
    // fall through to the error below
  }
  throw new OAuthError('invalid_request', 'Send a JSON or form-encoded token request.');
}

export function registerTokenRoute(route: RouteFn, deps: Deps): void {
  const { clock, random, store } = deps;

  route('POST', '/token', async (c) => {
    c.header('Cache-Control', 'no-store');
    c.header('Pragma', 'no-cache');
    const body = await parseBody(c);
    const code = body['pre-authorized_code'];
    const grantType = body['grant_type'];

    if (typeof code !== 'string' || code === '') {
      throw new OAuthError('invalid_request', 'The pre-authorized_code parameter is required.');
    }
    if (grantType !== PRE_AUTH_GRANT) {
      throw new OAuthError('unsupported_grant_type', 'Only the pre-authorized_code grant is supported.');
    }

    try {
      const consumed = await store.consumePreAuthCode(code);
      if (consumed === undefined) {
        throw new OAuthError('invalid_grant', 'The pre-authorized code is unknown, used or expired.');
      }

      const now = clock();
      const accessToken = randomToken(random);
      const cNonce = randomToken(random);
      await store.putAccessGrant({
        token: accessToken,
        name: consumed.name,
        expiresAt: now + ACCESS_TTL_MS,
      });
      await store.putNonce({ nonce: cNonce, expiresAt: now + NONCE_TTL_MS });

      return c.json({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: ACCESS_TTL_MS / 1000,
        c_nonce: cNonce,
        c_nonce_expires_in: NONCE_TTL_MS / 1000,
      });
    } catch (err) {
      if (err instanceof OAuthError) throw err;
      throw new OAuthError('server_error', 'Internal server error.');
    }
  });
}
