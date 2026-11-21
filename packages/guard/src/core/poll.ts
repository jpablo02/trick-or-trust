import type { DenyCode } from './deny.js';

/** Pause between polls after a transient error (milliseconds). */
export const POLL_PAUSE_MS = 1000;
/** Continuous transient errors for this long deny with `relay_unreachable` (milliseconds). */
export const POLL_ERROR_LIMIT_MS = 10_000;

/** One Relay poll outcome. `wellFormed` only matters for status 200 and is decided by the caller. */
export type PollAnswer =
  | { readonly kind: 'http'; readonly status: number; readonly wellFormed?: boolean }
  | { readonly kind: 'transport_error' };

/** Start (epoch ms) of the current run of continuous errors, or `undefined` when there is none. */
export interface ErrorWindow {
  readonly errorSince: number | undefined;
}

export type PollAction =
  | { readonly action: 'verify' }
  | { readonly action: 'again'; readonly errorWindow: ErrorWindow }
  | { readonly action: 'pause'; readonly ms: number; readonly errorWindow: ErrorWindow }
  | { readonly action: 'deny'; readonly code: DenyCode };

const deny = (code: DenyCode): PollAction => ({ action: 'deny', code });

/** Pure mapping from a Relay poll answer to the next step of the poll loop (Requirements 7.4, 11.1, 11.6). */
export function nextPollAction(answer: PollAnswer, errorWindow: ErrorWindow, now: number): PollAction {
  if (answer.kind === 'http') {
    const { status } = answer;
    if (status === 200) return answer.wellFormed === true ? { action: 'verify' } : deny('relay_bad_answer');
    if (status === 204) return { action: 'again', errorWindow: { errorSince: undefined } };
    if (status === 410) return deny('owner_no_answer');
    if (status !== 429 && !(Number.isInteger(status) && status >= 500 && status <= 599)) {
      return deny('relay_bad_answer');
    }
  }
  const errorSince = errorWindow.errorSince ?? now;
  if (now - errorSince >= POLL_ERROR_LIMIT_MS) return deny('relay_unreachable');
  return { action: 'pause', ms: POLL_PAUSE_MS, errorWindow: { errorSince } };
}
