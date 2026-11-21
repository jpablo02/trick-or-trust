import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import {
  bodyLimitMiddleware,
  createPollRegistry,
  createRateLimiter,
  hasChallengeCapacity,
  rateLimitMiddleware,
  storeFullResponse,
  tooManyPollsResponse,
} from './limits.js';

describe('bodyLimitMiddleware', () => {
  function app(): { app: Hono; parsed: { n: number } } {
    const parsed = { n: 0 };
    const a = new Hono();
    a.use('*', bodyLimitMiddleware());
    a.post('/x', async (c) => {
      parsed.n += 1;
      await c.req.text();
      return c.json({ ok: true });
    });
    return { app: a, parsed };
  }

  it('accepts 8,192 bytes', async () => {
    const { app: a } = app();
    const res = await a.request('/x', { method: 'POST', body: 'a'.repeat(8192) });
    expect(res.status).toBe(200);
  });

  it('rejects 8,193 bytes with 413 before the handler runs', async () => {
    const { app: a, parsed } = app();
    const res = await a.request('/x', { method: 'POST', body: 'a'.repeat(8193) });
    expect(res.status).toBe(413);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(parsed.n).toBe(0);
  });
});

describe('rate limiter', () => {
  it('admits exactly the limit per window, then reports seconds to window end', () => {
    const rl = createRateLimiter(3);
    expect(rl.check('a', 1000).allowed).toBe(true);
    expect(rl.check('a', 1001).allowed).toBe(true);
    expect(rl.check('a', 1002).allowed).toBe(true);
    expect(rl.check('a', 11_000)).toEqual({ allowed: false, retryAfterSeconds: 50 });
    expect(rl.check('b', 11_000).allowed).toBe(true);
  });

  it('starts a new window after 60 s', () => {
    const rl = createRateLimiter(1);
    rl.check('a', 0);
    expect(rl.check('a', 59_999).allowed).toBe(false);
    expect(rl.check('a', 60_000).allowed).toBe(true);
  });

  it('purge removes ended windows', () => {
    const rl = createRateLimiter(1);
    rl.check('a', 0);
    rl.check('b', 50_000);
    rl.purge(60_000);
    expect(rl.size()).toBe(1);
  });

  it('middleware answers 429 with Retry-After', async () => {
    let now = 0;
    const a = new Hono();
    a.use('*', rateLimitMiddleware(createRateLimiter(1), () => now, () => '1.2.3.4'));
    a.get('/x', (c) => c.text('ok'));
    expect((await a.request('/x')).status).toBe(200);
    now = 10_000;
    const res = await a.request('/x');
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('50');
  });
});

describe('capacity', () => {
  it('challenge capacity is strict', () => {
    expect(hasChallengeCapacity(999, 1000)).toBe(true);
    expect(hasChallengeCapacity(1000, 1000)).toBe(false);
  });

  it('503 responses', async () => {
    const a = new Hono();
    a.get('/full', (c) => storeFullResponse(c));
    a.get('/polls', (c) => tooManyPollsResponse(c));
    const full = await a.request('/full');
    const polls = await a.request('/polls');
    expect(full.status).toBe(503);
    expect(polls.status).toBe(503);
    expect(await polls.json()).toEqual({ error: 'too_many_polls' });
  });
});

describe('poll registry', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('times out after the hold and frees the slot', async () => {
    const reg = createPollRegistry(1);
    const p = reg.hold('id', 25_000)!;
    expect(reg.active()).toBe(1);
    vi.advanceTimersByTime(25_000);
    await expect(p).resolves.toBe('timeout');
    expect(reg.active()).toBe(0);
  });

  it('notify wakes every waiter on that id only', async () => {
    const reg = createPollRegistry(5);
    const a = reg.hold('x', 25_000)!;
    const b = reg.hold('x', 25_000)!;
    const c = reg.hold('y', 25_000)!;
    expect(reg.notify('x')).toBe(2);
    await expect(a).resolves.toBe('notified');
    await expect(b).resolves.toBe('notified');
    expect(reg.active()).toBe(1);
    vi.advanceTimersByTime(25_000);
    await expect(c).resolves.toBe('timeout');
  });

  it('refuses a new poll at capacity without affecting held polls', async () => {
    const reg = createPollRegistry(1);
    const first = reg.hold('x', 25_000)!;
    expect(reg.hold('x', 25_000)).toBeUndefined();
    expect(reg.active()).toBe(1);
    reg.notify('x');
    await expect(first).resolves.toBe('notified');
    expect(reg.hold('x', 25_000)).toBeDefined();
  });

  it('abort releases the slot and clears the timer', async () => {
    const reg = createPollRegistry(1);
    const ctl = new AbortController();
    const p = reg.hold('x', 25_000, ctl.signal)!;
    ctl.abort();
    await expect(p).resolves.toBe('aborted');
    expect(reg.active()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(reg.notify('x')).toBe(0);
  });

  it('an already aborted signal resolves aborted', async () => {
    const reg = createPollRegistry(1);
    const ctl = new AbortController();
    ctl.abort();
    await expect(reg.hold('x', 25_000, ctl.signal)!).resolves.toBe('aborted');
    expect(reg.active()).toBe(0);
  });
});
