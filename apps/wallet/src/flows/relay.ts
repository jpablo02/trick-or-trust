import type { ChallengeResponse } from '@trick-or-trust/seal';
import { isChallengeId, isRelayOrigin } from '@trick-or-trust/guard/wire';
import { HostNotAllowedError } from '../hosts.js';
import { parseChallenge } from './challenge.js';
import type { PendingChallenge } from './challenge.js';

/** Relay transport for the Approve flow (Requirements 17.1, 17.2, 17.7, 17.8). */

export type RelayErrorCode =
  | 'host_not_allowed'
  | 'unreachable'
  | 'rejected'
  | 'malformed'
  | 'not_found'
  | 'server_error';

/** Only transient failures are worth retrying. */
export const isRetryable = (code: RelayErrorCode): boolean =>
  code === 'unreachable' || code === 'server_error';

export interface RelayError {
  code: RelayErrorCode;
}

export type RelayResult<T> = { ok: true; value: T } | { ok: false; error: RelayError };

export const RELAY_TIMEOUT_MS = 10_000;

const fail = (code: RelayErrorCode): { ok: false; error: RelayError } => ({
  ok: false,
  error: { code },
});

/** Maps a thrown fetch failure. The host guard throws before any request leaves the browser. */
function mapThrown(error: unknown): RelayErrorCode {
  return error instanceof HostNotAllowedError ? 'host_not_allowed' : 'unreachable';
}

/**
 * Calls `fetch` with a 10 second timeout. Only the injected host-guarded fetch is used.
 * Never throws; the body of the answer is never returned in an error.
 */
async function send(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<RelayResult<Response>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), RELAY_TIMEOUT_MS);
  try {
    const res = await fetchFn(url, { ...init, signal: controller.signal });
    return { ok: true, value: res };
  } catch (error) {
    return fail(mapThrown(error));
  } finally {
    clearTimeout(timer);
  }
}

/** Validates origin and id. A bad origin cannot be on the allow-list, so no request is sent. */
function checkTarget(relayOrigin: string, id: string): RelayError | undefined {
  if (!isRelayOrigin(relayOrigin)) return { code: 'host_not_allowed' };
  if (!isChallengeId(id)) return { code: 'malformed' };
  return undefined;
}

/** GET `<origin>/v1/challenges/<id>`. Returns the shape-checked Challenge. */
export async function fetchRelayChallenge(
  fetchFn: typeof fetch,
  relayOrigin: string,
  id: string,
): Promise<RelayResult<PendingChallenge>> {
  const bad = checkTarget(relayOrigin, id);
  if (bad) return { ok: false, error: bad };

  const sent = await send(fetchFn, `${relayOrigin}/v1/challenges/${id}`, {
    method: 'GET',
    headers: { accept: 'application/json' },
    cache: 'no-store',
  });
  if (!sent.ok) return sent;

  const res = sent.value;
  if (res.status === 404) return fail('not_found');
  if (res.status !== 200) return fail('rejected');
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return fail('malformed');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return fail('malformed');
  const challenge = parseChallenge((body as Record<string, unknown>)['challenge']);
  if (challenge === undefined) return fail('malformed');
  return { ok: true, value: challenge };
}

/** POST `<origin>/v1/challenges/<id>/response`. Succeeds only on 202. */
export async function postRelayResponse(
  fetchFn: typeof fetch,
  relayOrigin: string,
  id: string,
  response: ChallengeResponse,
): Promise<RelayResult<true>> {
  const bad = checkTarget(relayOrigin, id);
  if (bad) return { ok: false, error: bad };
  if (typeof response?.jws !== 'string' || response.jws.length === 0) return fail('malformed');

  const sent = await send(fetchFn, `${relayOrigin}/v1/challenges/${id}/response`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jws: response.jws }),
    cache: 'no-store',
  });
  if (!sent.ok) return sent;
  const status = sent.value.status;
  if (status === 202) return { ok: true, value: true };
  if (status === 404) return fail('not_found');
  if (status >= 500 && status <= 599) return fail('server_error');
  return fail('rejected');
}
