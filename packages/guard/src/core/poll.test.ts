import { describe, expect, it } from 'vitest';
import { nextPollAction, type ErrorWindow, type PollAnswer, type PollAction } from './poll.js';

const http = (status: number, wellFormed?: boolean): PollAnswer =>
  wellFormed === undefined ? { kind: 'http', status } : { kind: 'http', status, wellFormed };
const transport: PollAnswer = { kind: 'transport_error' };
const none: ErrorWindow = { errorSince: undefined };
const NOW = 100_000;

const cases: ReadonlyArray<[string, PollAnswer, ErrorWindow, PollAction]> = [
  ['200 well-formed', http(200, true), none, { action: 'verify' }],
  ['200 malformed', http(200, false), none, { action: 'deny', code: 'relay_bad_answer' }],
  ['200 unchecked', http(200), none, { action: 'deny', code: 'relay_bad_answer' }],
  ['204 resets window', http(204), { errorSince: 95_000 }, { action: 'again', errorWindow: { errorSince: undefined } }],
  ['410', http(410), none, { action: 'deny', code: 'owner_no_answer' }],
  ['404', http(404), none, { action: 'deny', code: 'relay_bad_answer' }],
  ['400', http(400), none, { action: 'deny', code: 'relay_bad_answer' }],
  ['301', http(301), none, { action: 'deny', code: 'relay_bad_answer' }],
  ['600', http(600), none, { action: 'deny', code: 'relay_bad_answer' }],
  ['429 first error', http(429), none, { action: 'pause', ms: 1000, errorWindow: { errorSince: NOW } }],
  ['500 first error', http(500), none, { action: 'pause', ms: 1000, errorWindow: { errorSince: NOW } }],
  ['503 keeps window', http(503), { errorSince: 95_000 }, { action: 'pause', ms: 1000, errorWindow: { errorSince: 95_000 } }],
  ['transport first error', transport, none, { action: 'pause', ms: 1000, errorWindow: { errorSince: NOW } }],
  ['errors for 9.999 s', http(502), { errorSince: NOW - 9_999 }, { action: 'pause', ms: 1000, errorWindow: { errorSince: NOW - 9_999 } }],
  ['errors for 10 s', http(502), { errorSince: NOW - 10_000 }, { action: 'deny', code: 'relay_unreachable' }],
  ['transport for 12 s', transport, { errorSince: NOW - 12_000 }, { action: 'deny', code: 'relay_unreachable' }],
  ['429 for 10 s', http(429), { errorSince: NOW - 10_000 }, { action: 'deny', code: 'relay_unreachable' }],
  ['bad status ignores old window', http(404), { errorSince: NOW - 20_000 }, { action: 'deny', code: 'relay_bad_answer' }],
];

describe('nextPollAction', () => {
  it.each(cases)('%s', (_name, answer, window, expected) => {
    expect(nextPollAction(answer, window, NOW)).toEqual(expected);
  });
});
