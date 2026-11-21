import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { Hono } from 'hono';
import { createApp } from './app.js';
import type { Config } from './config.js';
import { ENTRY_LIFETIME_MS } from './constants.js';
import { createStore } from './store.js';

// Feature: guard, Property 3: Expired and aged entries are uniformly not found
// **Validates: Requirements 1.6, 2.2, 2.3, 5.6, 20.9**

const START = 1_000_000;
const UNKNOWN_ID = 'A'.repeat(43);

interface Harness {
  app: Hono;
  setNow(n: number): void;
}

function harness(): Harness {
  let now = START;
  let counter = 0;
  const config: Config = {
    port: 1,
    allowedOrigins: [],
    rateLimitPerMinute: 10_000,
    maxChallenges: 1000,
    maxPolls: 200,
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
  return { app, setNow: (n) => (now = n) };
}

const json = (app: Hono, path: string, method: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function create(h: Harness, ttlMs: number, answered: boolean): Promise<string> {
  const res = await json(h.app, '/v1/challenges', 'POST', {
    challenge: { nonce: 'n', audience: 'did:jwk:agent', purpose: 'run: ls', expiresAt: START + ttlMs },
  });
  expect(res.status).toBe(201);
  const id = ((await res.json()) as { id: string }).id;
  if (answered) {
    expect((await json(h.app, `/v1/challenges/${id}/response`, 'POST', { jws: 'a.b.c' })).status).toBe(202);
  }
  return id;
}

/** Status and body text of the answer for an id that never existed. */
async function unknownAnswer(path: (id: string) => string, method: string, body?: unknown) {
  const res = await json(harness().app, path(UNKNOWN_ID), method, body);
  return { status: res.status, text: await res.text() };
}

const scenario = fc.record({
  ttlMs: fc.integer({ min: 1, max: ENTRY_LIFETIME_MS }),
  answered: fc.boolean(),
  /** Time past the expiry instant, from exactly at it to well beyond. */
  overshootMs: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 10 * ENTRY_LIFETIME_MS })),
});

describe('expiry (Property 3)', () => {
  it('GET, POST response and poll treat expired entries as unknown', async () => {
    const unknownGet = await unknownAnswer((id) => `/v1/challenges/${id}`, 'GET');
    const unknownPost = await unknownAnswer((id) => `/v1/challenges/${id}/response`, 'POST', { jws: 'a.b.c' });
    expect(unknownGet.status).toBe(404);
    expect(unknownPost.status).toBe(404);

    await fc.assert(
      fc.asyncProperty(scenario, async ({ ttlMs, answered, overshootMs }) => {
        const at = START + ttlMs + overshootMs;

        // GET: same status and body as an id that never existed.
        const g = harness();
        const gid = await create(g, ttlMs, answered);
        g.setNow(at);
        const gres = await json(g.app, `/v1/challenges/${gid}`, 'GET');
        expect({ status: gres.status, text: await gres.text() }).toEqual(unknownGet);

        // POST response: same as unknown.
        const p = harness();
        const pid = await create(p, ttlMs, answered);
        p.setNow(at);
        const pres = await json(p.app, `/v1/challenges/${pid}/response`, 'POST', { jws: 'x.y.z' });
        expect({ status: pres.status, text: await pres.text() }).toEqual(unknownPost);

        // Poll: never delivers a response. It says expired (410) until any other
        // request purges the entry, and from then on it is the unknown answer.
        const q = harness();
        const qid = await create(q, ttlMs, answered);
        q.setNow(at);
        const first = await json(q.app, `/v1/challenges/${qid}/response`, 'GET');
        expect([404, 410]).toContain(first.status);
        expect(await first.text()).not.toContain('a.b.c');
        await json(q.app, `/v1/challenges/${UNKNOWN_ID}`, 'GET'); // any request purges
        const second = await json(q.app, `/v1/challenges/${qid}/response`, 'GET');
        const unknownPoll = await unknownAnswer((id) => `/v1/challenges/${id}/response`, 'GET');
        expect({ status: second.status, text: await second.text() }).toEqual(unknownPoll);
      }),
      { numRuns: 100 },
    );
  });

  it('no entry or rate counter is retrievable or kept 300 s or more after creation', () => {
    const times = fc.record({
      createdAt: fc.integer({ min: 0, max: 1_000_000_000 }),
      ageMs: fc.integer({ min: 0, max: 3 * ENTRY_LIFETIME_MS }),
      /** Challenge expiry relative to creation, possibly beyond the 300 s cap. */
      expiresAfterMs: fc.integer({ min: 1, max: 10 * ENTRY_LIFETIME_MS }),
    });
    fc.assert(
      fc.property(fc.array(times, { minLength: 1, maxLength: 20 }), (items) => {
        let seed = 0;
        const random = (n: number) => {
          seed += 1;
          const out = new Uint8Array(n);
          new DataView(out.buffer).setUint32(0, seed);
          return out;
        };
        const s = createStore(random);
        const now = Math.max(...items.map((i) => i.createdAt + i.ageMs));
        const rows = items.map((i, idx) => {
          const challenge = {
            nonce: 'n',
            audience: 'a',
            purpose: 'p',
            expiresAt: i.createdAt + i.expiresAfterMs,
          };
          const cid = s.addChallenge(challenge, i.createdAt);
          const bid = s.addBinding('did:jwk:x', 'c'.repeat(43), i.createdAt);
          s.rateCounters.set(`ip-${idx}`, { count: 1, windowStart: i.createdAt });
          return { ...i, cid, bid, key: `ip-${idx}` };
        });

        for (const r of rows) {
          const age = now - r.createdAt;
          const expired = now >= r.createdAt + r.expiresAfterMs || age >= ENTRY_LIFETIME_MS;
          expect(s.getChallenge(r.cid, now) === undefined).toBe(expired);
          expect(s.getBinding(r.bid, now) === undefined).toBe(age >= ENTRY_LIFETIME_MS);
        }

        s.purge(now);
        for (const e of s.challenges.values()) {
          expect(now - e.createdAt).toBeLessThan(ENTRY_LIFETIME_MS);
          expect(now).toBeLessThan(e.challenge.expiresAt);
        }
        for (const e of s.bindings.values()) expect(now - e.createdAt).toBeLessThan(ENTRY_LIFETIME_MS);
        for (const c of s.rateCounters.values()) expect(now - c.windowStart).toBeLessThan(ENTRY_LIFETIME_MS);
      }),
      { numRuns: 100 },
    );
  });
});
