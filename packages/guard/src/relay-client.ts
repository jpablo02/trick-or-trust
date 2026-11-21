// Relay client (Requirements 7.4, 7.7, 10.4, 10.8, 11.1). The Relay is an untrusted transport:
// this module only moves bytes and checks shapes. It never verifies a signature.
import type { Challenge } from '@trick-or-trust/seal';
import type { PollAnswer } from './core/poll.js';
import type { Network } from './deps.js';
import { isChallengeId, isPostResponseBody } from './wire/index.js';

/** Time limit for posting a Challenge (milliseconds). */
export const POST_TIMEOUT_MS = 5000;
/** Time limit for one long-poll request (milliseconds). The Relay holds for at most 25 s. */
export const POLL_TIMEOUT_MS = 30_000;

export type PostChallengeResult =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly code: 'relay_rejected' | 'relay_unavailable' };

/** A poll answer the core poll loop understands; `jws` is present only for a well-formed 200. */
export type RelayPollAnswer = PollAnswer & { readonly jws?: string };

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function base(origin: string): string {
  return origin.replace(/\/+$/, '');
}

/** POST /v1/challenges. 201 with a valid id gives the id; any other answer is a failure code. */
export async function postChallenge(
  net: Network,
  relayOrigin: string,
  challenge: Challenge,
): Promise<PostChallengeResult> {
  let res: Awaited<ReturnType<Network['request']>>;
  try {
    res = await net.request({
      method: 'POST',
      url: `${base(relayOrigin)}/v1/challenges`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ challenge }),
      timeoutMs: POST_TIMEOUT_MS,
    });
  } catch {
    return { ok: false, code: 'relay_unavailable' };
  }
  if (res.status !== 201) return { ok: false, code: 'relay_rejected' };
  const parsed = parseJson(res.body);
  const id =
    typeof parsed === 'object' && parsed !== null ? (parsed as { id?: unknown }).id : undefined;
  if (!isChallengeId(id)) return { ok: false, code: 'relay_rejected' };
  return { ok: true, id };
}

/**
 * GET /v1/challenges/:id/response. Returns the raw outcome for `nextPollAction`:
 * a transport failure is `transport_error`; an HTTP answer carries its status, and for 200 whether
 * the body is `{ "jws": <non-empty string> }`.
 */
export async function pollResponse(
  net: Network,
  relayOrigin: string,
  id: string,
  timeoutMs: number = POLL_TIMEOUT_MS,
): Promise<RelayPollAnswer> {
  if (!isChallengeId(id)) return { kind: 'http', status: 200, wellFormed: false };
  let res: Awaited<ReturnType<Network['request']>>;
  try {
    res = await net.request({
      method: 'GET',
      url: `${base(relayOrigin)}/v1/challenges/${id}/response`,
      timeoutMs,
    });
  } catch {
    return { kind: 'transport_error' };
  }
  if (res.status !== 200) return { kind: 'http', status: res.status };
  const body = parseJson(res.body);
  if (!isPostResponseBody(body)) return { kind: 'http', status: 200, wellFormed: false };
  return { kind: 'http', status: 200, wellFormed: true, jws: body.jws };
}
