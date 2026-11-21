import { describe, expect, it } from 'vitest';
import type { Challenge } from '@trick-or-trust/seal';
import { nextPollAction } from './core/poll.js';
import { createScriptedNetwork, createVirtualClock } from './testing/index.js';
import { pollResponse, postChallenge } from './relay-client.js';

const ORIGIN = 'https://relay.example';
const ID = 'A'.repeat(43);
const challenge = { nonce: 'n' } as unknown as Challenge;

function setup() {
  const net = createScriptedNetwork(createVirtualClock());
  return net;
}

describe('postChallenge', () => {
  it('returns the id on 201 and uses a 5 s timeout', async () => {
    const net = setup();
    net.script(`${ORIGIN}/v1/challenges`, { status: 201, body: JSON.stringify({ id: ID }) }, 'POST');
    expect(await postChallenge(net, ORIGIN, challenge)).toEqual({ ok: true, id: ID });
    expect(net.requests[0]?.timeoutMs).toBe(5000);
    expect(JSON.parse(net.requests[0]?.body ?? '')).toEqual({ challenge });
  });

  it.each([400, 413, 429, 503, 200])('maps status %i to relay_rejected', async (status) => {
    const net = setup();
    net.script(ORIGIN, { status, body: JSON.stringify({ id: ID }) });
    expect(await postChallenge(net, ORIGIN, challenge)).toEqual({ ok: false, code: 'relay_rejected' });
  });

  it('rejects a 201 with a malformed id or body', async () => {
    for (const body of ['not json', '{}', JSON.stringify({ id: 'short' })]) {
      const net = setup();
      net.script(ORIGIN, { status: 201, body });
      expect(await postChallenge(net, ORIGIN, challenge)).toEqual({ ok: false, code: 'relay_rejected' });
    }
  });

  it.each(['timeout', 'connect', 'aborted'] as const)('maps %s to relay_unavailable', async (drop) => {
    const net = setup();
    net.script(ORIGIN, { drop });
    expect(await postChallenge(net, ORIGIN, challenge)).toEqual({ ok: false, code: 'relay_unavailable' });
  });
});

describe('pollResponse', () => {
  it('returns the jws on a well-formed 200 with a 30 s timeout', async () => {
    const net = setup();
    net.script(`${ORIGIN}/v1/challenges/${ID}/response`, { status: 200, body: '{"jws":"a.b.c"}' }, 'GET');
    const answer = await pollResponse(net, ORIGIN, ID);
    expect(answer).toEqual({ kind: 'http', status: 200, wellFormed: true, jws: 'a.b.c' });
    expect(net.requests[0]?.timeoutMs).toBe(30_000);
    expect(nextPollAction(answer, { errorSince: undefined }, 0).action).toBe('verify');
  });

  it('marks malformed 200 bodies as not well formed', async () => {
    for (const body of ['nope', '{}', '{"jws":""}', '{"jws":5}', '[]']) {
      const net = setup();
      net.script(ORIGIN, { status: 200, body });
      const answer = await pollResponse(net, ORIGIN, ID);
      expect(answer).toEqual({ kind: 'http', status: 200, wellFormed: false });
      expect(nextPollAction(answer, { errorSince: undefined }, 0)).toEqual({
        action: 'deny',
        code: 'relay_bad_answer',
      });
    }
  });

  it('passes other statuses through', async () => {
    for (const status of [204, 404, 410, 429, 503]) {
      const net = setup();
      net.script(ORIGIN, { status });
      expect(await pollResponse(net, ORIGIN, ID)).toEqual({ kind: 'http', status });
    }
  });

  it('reports transport failure', async () => {
    const net = setup();
    net.script(ORIGIN, { drop: 'timeout' });
    expect(await pollResponse(net, ORIGIN, ID)).toEqual({ kind: 'transport_error' });
  });

  it('does not contact the Relay for an invalid id', async () => {
    const net = setup();
    const answer = await pollResponse(net, ORIGIN, '../x');
    expect(answer).toEqual({ kind: 'http', status: 200, wellFormed: false });
    expect(net.requests).toHaveLength(0);
  });
});
