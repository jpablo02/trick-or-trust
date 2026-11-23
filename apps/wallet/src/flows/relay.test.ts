import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostNotAllowedError } from '../hosts.js';
import { RELAY_TIMEOUT_MS, fetchRelayChallenge, postRelayResponse } from './relay.js';

const ORIGIN = 'https://relay.example.com';
const ID = 'A'.repeat(43);
const CHALLENGE = { nonce: 'n1', audience: 'did:jwk:abc', purpose: 'Write File x', expiresAt: 1_900_000_000_000 };

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const fakeFetch = (impl: (url: string, init: RequestInit) => Promise<Response>) => {
  const fn = vi.fn(impl);
  return { fn, fetch: fn as unknown as typeof fetch };
};

afterEach(() => vi.useRealTimers());

describe('fetchRelayChallenge', () => {
  it('returns the parsed challenge on 200', async () => {
    const { fn, fetch } = fakeFetch(async () => json(200, { challenge: CHALLENGE }));
    const r = await fetchRelayChallenge(fetch, ORIGIN, ID);
    expect(r).toEqual({ ok: true, value: CHALLENGE });
    expect(fn.mock.calls[0]?.[0]).toBe(`${ORIGIN}/v1/challenges/${ID}`);
    expect(fn.mock.calls[0]?.[1].method).toBe('GET');
  });

  it('maps a host guard error to host_not_allowed', async () => {
    const { fetch } = fakeFetch(async () => {
      throw new HostNotAllowedError(ORIGIN);
    });
    expect(await fetchRelayChallenge(fetch, ORIGIN, ID)).toEqual({ ok: false, error: { code: 'host_not_allowed' } });
  });

  it('sends no request for a bad origin or a bad id', async () => {
    const { fn, fetch } = fakeFetch(async () => json(200, { challenge: CHALLENGE }));
    expect(await fetchRelayChallenge(fetch, 'http://evil.example.com', ID)).toEqual({
      ok: false,
      error: { code: 'host_not_allowed' },
    });
    expect(await fetchRelayChallenge(fetch, ORIGIN, 'short')).toEqual({ ok: false, error: { code: 'malformed' } });
    expect(fn).not.toHaveBeenCalled();
  });

  it('maps a network failure to unreachable', async () => {
    const { fetch } = fakeFetch(async () => {
      throw new TypeError('network down');
    });
    expect(await fetchRelayChallenge(fetch, ORIGIN, ID)).toEqual({ ok: false, error: { code: 'unreachable' } });
  });

  it('maps 404 to not_found', async () => {
    const { fetch } = fakeFetch(async () => json(404, {}));
    expect(await fetchRelayChallenge(fetch, ORIGIN, ID)).toEqual({ ok: false, error: { code: 'not_found' } });
  });

  it('maps every other non-200 status to rejected', async () => {
    for (const status of [400, 403, 500, 503]) {
      const { fetch } = fakeFetch(async () => json(status, {}));
      expect(await fetchRelayChallenge(fetch, ORIGIN, ID)).toEqual({ ok: false, error: { code: 'rejected' } });
    }
  });

  it('maps bad JSON or a bad challenge shape to malformed', async () => {
    const notJson = fakeFetch(async () => new Response('nope', { status: 200 }));
    expect(await fetchRelayChallenge(notJson.fetch, ORIGIN, ID)).toEqual({ ok: false, error: { code: 'malformed' } });
    const badShape = fakeFetch(async () => json(200, { challenge: { nonce: 1 } }));
    expect(await fetchRelayChallenge(badShape.fetch, ORIGIN, ID)).toEqual({ ok: false, error: { code: 'malformed' } });
    const noKey = fakeFetch(async () => json(200, []));
    expect(await fetchRelayChallenge(noKey.fetch, ORIGIN, ID)).toEqual({ ok: false, error: { code: 'malformed' } });
  });

  it('gives up with unreachable after the 10 second timeout', async () => {
    vi.useFakeTimers();
    const { fetch } = fakeFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const pending = fetchRelayChallenge(fetch, ORIGIN, ID);
    await vi.advanceTimersByTimeAsync(RELAY_TIMEOUT_MS);
    expect(await pending).toEqual({ ok: false, error: { code: 'unreachable' } });
  });
});

describe('postRelayResponse', () => {
  it('posts the jws once and succeeds on 202', async () => {
    const { fn, fetch } = fakeFetch(async () => new Response(null, { status: 202 }));
    const r = await postRelayResponse(fetch, ORIGIN, ID, { nonce: 'n1', jws: 'a.b.c' } as never);
    expect(r).toEqual({ ok: true, value: true });
    expect(fn).toHaveBeenCalledTimes(1);
    const [url, init] = fn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${ORIGIN}/v1/challenges/${ID}/response`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ jws: 'a.b.c' });
  });

  it('maps 404 to not_found, 5xx to server_error, other statuses to rejected', async () => {
    const expected: Array<[number, string]> = [
      [404, 'not_found'],
      [500, 'server_error'],
      [503, 'server_error'],
      [400, 'rejected'],
      [403, 'rejected'],
      [409, 'rejected'],
      [413, 'rejected'],
      [200, 'rejected'],
    ];
    for (const [status, code] of expected) {
      const { fetch } = fakeFetch(async () => new Response(null, { status }));
      expect(await postRelayResponse(fetch, ORIGIN, ID, { jws: 'a.b.c' } as never)).toEqual({
        ok: false,
        error: { code },
      });
    }
  });

  it('maps a post timeout to unreachable', async () => {
    vi.useFakeTimers();
    const { fetch } = fakeFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const pending = postRelayResponse(fetch, ORIGIN, ID, { jws: 'a.b.c' } as never);
    await vi.advanceTimersByTimeAsync(RELAY_TIMEOUT_MS);
    expect(await pending).toEqual({ ok: false, error: { code: 'unreachable' } });
  });

  it('maps host guard and network errors', async () => {
    const blocked = fakeFetch(async () => {
      throw new HostNotAllowedError(ORIGIN);
    });
    expect(await postRelayResponse(blocked.fetch, ORIGIN, ID, { jws: 'a.b.c' } as never)).toEqual({
      ok: false,
      error: { code: 'host_not_allowed' },
    });
    const down = fakeFetch(async () => {
      throw new TypeError('down');
    });
    expect(await postRelayResponse(down.fetch, ORIGIN, ID, { jws: 'a.b.c' } as never)).toEqual({
      ok: false,
      error: { code: 'unreachable' },
    });
  });

  it('sends nothing for a bad id, bad origin or empty jws', async () => {
    const { fn, fetch } = fakeFetch(async () => new Response(null, { status: 202 }));
    expect((await postRelayResponse(fetch, ORIGIN, 'x', { jws: 'a.b.c' } as never)).ok).toBe(false);
    expect((await postRelayResponse(fetch, `${ORIGIN}/path`, ID, { jws: 'a.b.c' } as never)).ok).toBe(false);
    expect(await postRelayResponse(fetch, ORIGIN, ID, { jws: '' } as never)).toEqual({
      ok: false,
      error: { code: 'malformed' },
    });
    expect(fn).not.toHaveBeenCalled();
  });
});
