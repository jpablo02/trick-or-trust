import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Hono } from 'hono';
import { createApp } from './app.js';
import type { Config } from './config.js';

const ORIGIN = 'https://wallet.example';

interface Harness {
  app: Hono;
  setNow(n: number): void;
  now(): number;
}

function harness(overrides: Partial<Config> = {}): Harness {
  let now = 1_000_000;
  let counter = 0;
  const config: Config = {
    port: 1,
    allowedOrigins: [ORIGIN],
    rateLimitPerMinute: 10_000,
    maxChallenges: 1000,
    maxPolls: 200,
    ...overrides,
  };
  const app = createApp({
    config,
    clock: () => now,
    random: (n) => {
      counter += 1;
      const out = new Uint8Array(n);
      new DataView(out.buffer).setUint32(0, counter);
      return out;
    },
    clientAddress: () => '127.0.0.1',
  });
  return { app, setNow: (n) => (now = n), now: () => now };
}

const post = (app: Hono, path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

const challenge = (h: Harness, ttlMs = 60_000) => ({
  nonce: 'n-1',
  audience: 'did:jwk:agent',
  purpose: 'run: ls',
  expiresAt: h.now() + ttlMs,
});

async function create(h: Harness, ttlMs = 60_000): Promise<string> {
  const res = await post(h.app, '/v1/challenges', { challenge: challenge(h, ttlMs) });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

describe('POST /v1/challenges', () => {
  it('stores a valid challenge and returns a 43-character id', async () => {
    const h = harness();
    const id = await create(h);
    expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await create(h)).not.toBe(id);
  });

  it('returns the challenge exactly as stored', async () => {
    const h = harness();
    const c = challenge(h);
    const id = ((await (await post(h.app, '/v1/challenges', { challenge: c })).json()) as { id: string }).id;
    const res = await h.app.request(`/v1/challenges/${id}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ challenge: c });
    expect((await h.app.request(`/v1/challenges/${id}`)).status).toBe(200);
  });

  it.each([
    ['not json', 'nope'],
    ['no challenge', {}],
    ['missing nonce', { challenge: { audience: 'a', purpose: 'p', expiresAt: 1_030_000 } }],
    ['wrong type', { challenge: { nonce: 'n', audience: 'a', purpose: 'p', expiresAt: '1030000' } }],
    ['fractional expiry', { challenge: { nonce: 'n', audience: 'a', purpose: 'p', expiresAt: 1_030_000.5 } }],
    ['empty purpose', { challenge: { nonce: 'n', audience: 'a', purpose: '', expiresAt: 1_030_000 } }],
  ])('rejects %s with 400 malformed_challenge', async (_name, body) => {
    const h = harness();
    const res = await post(h.app, '/v1/challenges', body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'malformed_challenge' });
  });

  it('rejects an expiry more than 300 s ahead and one at or before now', async () => {
    const h = harness();
    const far = await post(h.app, '/v1/challenges', { challenge: challenge(h, 300_001) });
    expect(far.status).toBe(400);
    expect(await far.json()).toEqual({ error: 'expiry_too_far' });
    expect((await post(h.app, '/v1/challenges', { challenge: challenge(h, 300_000) })).status).toBe(201);
    const past = await post(h.app, '/v1/challenges', { challenge: challenge(h, 0) });
    expect(past.status).toBe(400);
    expect(await past.json()).toEqual({ error: 'already_expired' });
  });

  it('answers 503 when the store is full and does not evict', async () => {
    const h = harness({ maxChallenges: 1 });
    const id = await create(h);
    const res = await post(h.app, '/v1/challenges', { challenge: challenge(h) });
    expect(res.status).toBe(503);
    expect((await h.app.request(`/v1/challenges/${id}`)).status).toBe(200);
  });

  it('answers 413 for a body over 8,192 bytes', async () => {
    const h = harness();
    const res = await post(h.app, '/v1/challenges', 'x'.repeat(8193));
    expect(res.status).toBe(413);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('GET /v1/challenges/:id and expiry', () => {
  it('answers an identical 404 for unknown, malformed, expired and answered ids', async () => {
    const h = harness();
    const expired = await create(h, 1000);
    const answered = await create(h);
    await post(h.app, `/v1/challenges/${answered}/response`, { jws: 'a.b.c' });
    h.setNow(h.now() + 1000);
    const bodies: string[] = [];
    for (const id of [expired, answered, 'A'.repeat(43), 'short']) {
      const res = await h.app.request(`/v1/challenges/${id}`);
      expect(res.status).toBe(404);
      bodies.push(await res.text());
    }
    expect(new Set(bodies).size).toBe(1);
    expect(bodies[0]).toBe('{"error":"not_found"}');
  });

  it('answers byte-equal 404s (status, headers, body) for unknown, expired and answered ids', async () => {
    const h = harness();
    const expired = await create(h, 1000);
    const answered = await create(h);
    expect((await post(h.app, `/v1/challenges/${answered}/response`, { jws: 'a.b.c' })).status).toBe(202);
    h.setNow(h.now() + 1000);
    const snapshot = async (id: string) => {
      const res = await h.app.request(`/v1/challenges/${id}`, { headers: { Origin: ORIGIN } });
      return {
        status: res.status,
        headers: [...res.headers.entries()].sort(([a], [b]) => a.localeCompare(b)),
        body: new Uint8Array(await res.arrayBuffer()),
      };
    };
    const unknown = await snapshot('Z'.repeat(43));
    expect(unknown.status).toBe(404);
    expect(unknown.headers).toContainEqual(['cache-control', 'no-store']);
    expect(await snapshot(expired)).toEqual(unknown);
    expect(await snapshot(answered)).toEqual(unknown);
  });
});

describe('POST /v1/challenges/:id/response', () => {
  it('stores once (202), then 409, and keeps the first response', async () => {
    const h = harness();
    const id = await create(h);
    expect((await post(h.app, `/v1/challenges/${id}/response`, { jws: 'first' })).status).toBe(202);
    expect((await post(h.app, `/v1/challenges/${id}/response`, { jws: 'second' })).status).toBe(409);
    const poll = await h.app.request(`/v1/challenges/${id}/response`);
    expect(await poll.json()).toEqual({ jws: 'first' });
  });

  it('answers 400 for a bad body and leaves the challenge open', async () => {
    const h = harness();
    const id = await create(h);
    for (const body of ['nope', {}, { jws: '' }, { jws: 5 }]) {
      expect((await post(h.app, `/v1/challenges/${id}/response`, body)).status).toBe(400);
    }
    expect((await h.app.request(`/v1/challenges/${id}`)).status).toBe(200);
    expect((await post(h.app, `/v1/challenges/${id}/response`, { jws: 'ok' })).status).toBe(202);
  });

  it('answers 404 for unknown and expired ids', async () => {
    const h = harness();
    const id = await create(h, 1000);
    expect((await post(h.app, `/v1/challenges/${'B'.repeat(43)}/response`, { jws: 'x' })).status).toBe(404);
    h.setNow(h.now() + 1000);
    const res = await post(h.app, `/v1/challenges/${id}/response`, { jws: 'x' });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  });
});

describe('GET /v1/challenges/:id/response (long-poll)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('returns a stored response at once, then deletes challenge and response', async () => {
    const h = harness();
    const id = await create(h);
    await post(h.app, `/v1/challenges/${id}/response`, { jws: 'a.b.c' });
    const res = await h.app.request(`/v1/challenges/${id}/response`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ jws: 'a.b.c' });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect((await h.app.request(`/v1/challenges/${id}/response`)).status).toBe(404);
    expect((await h.app.request(`/v1/challenges/${id}`)).status).toBe(404);
    expect((await post(h.app, `/v1/challenges/${id}/response`, { jws: 'x' })).status).toBe(404);
  });

  it('answers 404 immediately for an unknown id', async () => {
    const h = harness();
    const res = await h.app.request(`/v1/challenges/${'C'.repeat(43)}/response`);
    expect(res.status).toBe(404);
  });

  it('holds, then releases with 200 when the response arrives', async () => {
    const h = harness();
    const id = await create(h);
    const pending = h.app.request(`/v1/challenges/${id}/response`);
    await vi.advanceTimersByTimeAsync(5000);
    await post(h.app, `/v1/challenges/${id}/response`, { jws: 'late' });
    const res = await pending;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ jws: 'late' });
  });

  it('answers 204 with an empty body after 25 s', async () => {
    const h = harness();
    const id = await create(h);
    const pending = Promise.resolve(h.app.request(`/v1/challenges/${id}/response`));
    let settled = false;
    void pending.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(24_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const res = await pending;
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    // The challenge is still open for the next poll.
    expect((await h.app.request(`/v1/challenges/${id}`)).status).toBe(200);
  });

  it('answers 410 when the challenge expires during the hold', async () => {
    const h = harness();
    const id = await create(h, 3000);
    const pending = h.app.request(`/v1/challenges/${id}/response`);
    h.setNow(h.now() + 3000);
    await vi.advanceTimersByTimeAsync(3000);
    expect((await pending).status).toBe(410);
  });

  it('answers 410 for a fresh poll after expiry', async () => {
    const h = harness();
    const id = await create(h, 3000);
    h.setNow(h.now() + 3000);
    expect((await h.app.request(`/v1/challenges/${id}/response`)).status).toBe(410);
  });

  it('answers 503 when the poll limit is reached and leaves held polls alone', async () => {
    const h = harness({ maxPolls: 1 });
    const id = await create(h);
    const held = h.app.request(`/v1/challenges/${id}/response`);
    await vi.advanceTimersByTimeAsync(10);
    expect((await h.app.request(`/v1/challenges/${id}/response`)).status).toBe(503);
    await post(h.app, `/v1/challenges/${id}/response`, { jws: 'x' });
    expect((await held).status).toBe(200);
  });

  it('keeps the response available after a client disconnect', async () => {
    const h = harness();
    const id = await create(h);
    const ac = new AbortController();
    const pending = Promise.resolve(
      h.app.request(new Request(`http://localhost/v1/challenges/${id}/response`, { signal: ac.signal })),
    );
    await vi.advanceTimersByTimeAsync(10);
    ac.abort();
    await pending.catch(() => undefined);
    await post(h.app, `/v1/challenges/${id}/response`, { jws: 'kept' });
    const res = await h.app.request(`/v1/challenges/${id}/response`);
    expect(await res.json()).toEqual({ jws: 'kept' });
  });
});

describe('headers, CORS and errors', () => {
  it('sets no-store on success, 404, 400 and unknown routes', async () => {
    const h = harness();
    const id = await create(h);
    const responses = [
      await h.app.request(`/v1/challenges/${id}`),
      await h.app.request(`/v1/challenges/${'D'.repeat(43)}`),
      await post(h.app, '/v1/challenges', 'nope'),
      await h.app.request('/nothing'),
    ];
    for (const r of responses) expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('emits CORS headers only for an exactly listed origin', async () => {
    const h = harness();
    const ok = await h.app.request('/v1/challenges/x', { headers: { Origin: ORIGIN } });
    expect(ok.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    for (const origin of [`${ORIGIN}/`, 'https://evil.example', 'http://wallet.example']) {
      const res = await h.app.request('/v1/challenges/x', { headers: { Origin: origin } });
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
    const preflight = await h.app.request('/v1/challenges', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
    });
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
    expect(preflight.headers.get('access-control-allow-methods')).toBeNull();
  });

  it('emits no CORS headers when the allow-list is empty', async () => {
    const h = harness({ allowedOrigins: [] });
    const res = await h.app.request('/v1/challenges/x', { headers: { Origin: ORIGIN } });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('answers 429 with Retry-After after the per-minute limit', async () => {
    const h = harness({ rateLimitPerMinute: 2 });
    await h.app.request('/x');
    await h.app.request('/x');
    const res = await h.app.request('/x');
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('returns a generic 500 and keeps serving', async () => {
    let boom = true;
    const app = createApp({
      config: { port: 1, allowedOrigins: [], rateLimitPerMinute: 100, maxChallenges: 10, maxPolls: 10 },
      clock: () => 1_000_000,
      random: (n) => {
        if (boom) {
          boom = false;
          throw new Error('secret stack detail');
        }
        return new Uint8Array(n).fill(7);
      },
      clientAddress: () => 'a',
    });
    const body = { challenge: { nonce: 'n', audience: 'a', purpose: 'p', expiresAt: 1_030_000 } };
    const res = await post(app, '/v1/challenges', body);
    expect(res.status).toBe(500);
    expect(await res.text()).toBe('{"error":"internal_error"}');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect((await post(app, '/v1/challenges', body)).status).toBe(201);
  });
});
