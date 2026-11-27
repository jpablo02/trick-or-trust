// Routes for the owner-signed revocation list (gatekeeper Requirement 12).
// The signature is the authorization: no login. The owner DID comes from the payload `iss`
// and is never logged (the logger records method, path and status only).
import type { Context, Handler } from 'hono';
import { base64url } from 'jose';
import { didToJwk } from '@trick-or-trust/seal';
import type { Deps } from './deps.js';
import { errorBody } from './errors.js';

type RouteFn = (method: 'GET' | 'PUT', path: string, handler: Handler) => void;

export const REVOCATIONS_PATH = '/v1/revocations';
/** Body limit of PUT /v1/revocations: 100 KiB. */
export const MAX_REVOCATION_BODY = 100 * 1024;

function unavailable(c: Context): Response {
  return c.json(
    errorBody('temporarily_unavailable', 'Revocation lists are not available right now.'),
    503,
  );
}

function invalid(c: Context, description: string): Response {
  return c.json(errorBody('invalid_request', description), 400);
}

/** The `iss` claim of a compact JWS payload, read without verifying. */
function issuerOf(jws: string): string | undefined {
  const parts = jws.split('.');
  if (parts.length !== 3) return undefined;
  try {
    const payload: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(base64url.decode(parts[1] as string)),
    );
    if (typeof payload !== 'object' || payload === null) return undefined;
    const iss = (payload as Record<string, unknown>)['iss'];
    return typeof iss === 'string' ? iss : undefined;
  } catch {
    return undefined;
  }
}

export function registerRevocationRoutes(route: RouteFn, deps: Deps): void {
  const { rateLimiter, clientAddress } = deps;

  route('PUT', REVOCATIONS_PATH, async (c) => {
    c.header('Cache-Control', 'no-store');
    const store = deps.revocations;
    if (store === undefined) return unavailable(c);
    if (!rateLimiter.allow(clientAddress(c))) {
      c.header('Retry-After', '60');
      return c.json(errorBody('too_many_requests', 'Too many requests. Try again later.'), 429);
    }

    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return invalid(c, 'The body must be JSON.');
    }
    const jws =
      typeof body === 'object' && body !== null && !Array.isArray(body)
        ? (body as Record<string, unknown>)['jws']
        : undefined;
    if (typeof jws !== 'string') return invalid(c, 'The body must be {"jws": "..."}.');
    const did = issuerOf(jws);
    if (did === undefined || !didToJwk(did).ok) return invalid(c, 'The list is not valid.');

    let result;
    try {
      result = await store.put(did, jws);
    } catch {
      return unavailable(c);
    }
    switch (result.kind) {
      case 'stored':
      case 'unchanged':
        return c.body(null, 204);
      case 'invalid':
        return invalid(c, 'The list is not valid.');
      case 'conflict':
        return c.json(
          errorBody('invalid_request', 'A list with a higher or equal version is stored.', {
            stored: result.stored,
          }),
          409,
        );
      case 'full':
        return c.json(errorBody('server_error', 'The store is full.'), 507);
      case 'blocked':
        return unavailable(c);
    }
  });

  route('GET', REVOCATIONS_PATH, (c) => {
    c.header('Cache-Control', 'no-store');
    const store = deps.revocations;
    if (store === undefined) return unavailable(c);
    if (!rateLimiter.allow(clientAddress(c))) {
      c.header('Retry-After', '60');
      return c.json(errorBody('too_many_requests', 'Too many requests. Try again later.'), 429);
    }
    const did = c.req.query('did');
    if (did === undefined || !didToJwk(did).ok) return invalid(c, 'The did parameter is not valid.');
    const jws = store.get(did);
    if (jws === undefined) return c.json(errorBody('not_found', 'No list for this owner.'), 404);
    return c.json({ jws }, 200);
  });
}
