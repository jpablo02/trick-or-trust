// Feature: guard, Property 4: Challenge lifecycle matches a reference model
// Validates: Requirements 2.5, 3.1, 3.2, 3.3, 3.4, 3.6, 20.9
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { Hono } from 'hono';
import { createApp } from './app.js';
import type { Config } from './config.js';

const START = 1_000_000;

function makeRelay(): { app: Hono; setNow(n: number): void; now(): number } {
  let now = START;
  let counter = 0;
  const config: Config = {
    port: 1,
    allowedOrigins: [],
    rateLimitPerMinute: 1_000_000,
    maxChallenges: 10_000,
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
  return { app, setNow: (n) => (now = n), now: () => now };
}

const postJson = (app: Hono, path: string, body: unknown) =>
  app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

const malformedBodies: unknown[] = ['nope', {}, { jws: '' }, { jws: 5 }, { jws: null }, [], 'null'];

type Op =
  | { kind: 'create'; ttl: number }
  | { kind: 'get'; target: number }
  | { kind: 'respond'; target: number }
  | { kind: 'badRespond'; target: number; body: number }
  | { kind: 'poll'; target: number }
  | { kind: 'advance'; ms: number };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('create' as const), ttl: fc.integer({ min: 1, max: 300_000 }) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('get' as const), target: fc.nat(20) }) },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant('respond' as const), target: fc.nat(20) }) },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant('badRespond' as const),
      target: fc.nat(20),
      body: fc.nat(malformedBodies.length - 1),
    }),
  },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant('poll' as const), target: fc.nat(20) }) },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant('advance' as const),
      ms: fc.oneof(fc.integer({ min: 0, max: 5_000 }), fc.integer({ min: 0, max: 200_000 })),
    }),
  },
);

interface ModelEntry {
  id: string;
  expiresAt: number;
  purpose: string;
  response?: string;
  gone: boolean;
}

describe('Property 4: challenge lifecycle matches a reference model', () => {
  it('agrees with the reference model on every status code and body', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 40 }), async (ops) => {
        const relay = makeRelay();
        const model: ModelEntry[] = [];
        let seq = 0;
        const pick = (t: number): ModelEntry | undefined => (model.length === 0 ? undefined : model[t % model.length]);
        // Every request except a response poll purges expired entries first.
        const purgeModel = (): void => {
          for (const m of model) if (!m.gone && relay.now() >= m.expiresAt) m.gone = true;
        };

        for (const op of ops) {
          switch (op.kind) {
            case 'advance':
              relay.setNow(relay.now() + op.ms);
              break;
            case 'create': {
              purgeModel();
              seq += 1;
              const expiresAt = relay.now() + op.ttl;
              const purpose = `run ${seq}`;
              const res = await postJson(relay.app, '/v1/challenges', {
                challenge: { nonce: `n-${seq}`, audience: 'did:jwk:agent', purpose, expiresAt },
              });
              expect(res.status).toBe(201);
              const id = ((await res.json()) as { id: string }).id;
              expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
              expect(model.some((m) => m.id === id)).toBe(false);
              model.push({ id, expiresAt, purpose, gone: false });
              break;
            }
            case 'get': {
              purgeModel();
              const m = pick(op.target);
              if (m === undefined) break;
              const res = await relay.app.request(`/v1/challenges/${m.id}`);
              if (m.gone || m.response !== undefined) {
                expect(res.status).toBe(404);
                expect(await res.text()).toBe('{"error":"not_found"}');
              } else {
                expect(res.status).toBe(200);
                const body = (await res.json()) as { challenge: { purpose: string; expiresAt: number } };
                expect(body.challenge.purpose).toBe(m.purpose);
                expect(body.challenge.expiresAt).toBe(m.expiresAt);
              }
              break;
            }
            case 'respond': {
              purgeModel();
              const m = pick(op.target);
              if (m === undefined) break;
              seq += 1;
              const jws = `jws-${seq}`;
              const res = await postJson(relay.app, `/v1/challenges/${m.id}/response`, { jws });
              if (m.gone) {
                expect(res.status).toBe(404);
              } else if (m.response !== undefined) {
                expect(res.status).toBe(409);
              } else {
                expect(res.status).toBe(202);
                m.response = jws;
              }
              break;
            }
            case 'badRespond': {
              purgeModel();
              const m = pick(op.target);
              if (m === undefined) break;
              const res = await postJson(relay.app, `/v1/challenges/${m.id}/response`, malformedBodies[op.body]);
              if (m.gone) expect(res.status).toBe(404);
              else if (m.response !== undefined) expect(res.status).toBe(409);
              else expect(res.status).toBe(400);
              break;
            }
            case 'poll': {
              const m = pick(op.target);
              if (m === undefined) break;
              const expired = relay.now() >= m.expiresAt;
              // A live, unanswered challenge would hold the poll open; that path is not under test here.
              if (!m.gone && !expired && m.response === undefined) break;
              const res = await relay.app.request(`/v1/challenges/${m.id}/response`);
              if (m.gone) {
                expect(res.status).toBe(404);
              } else if (expired) {
                expect(res.status).toBe(410);
                m.gone = true;
              } else {
                expect(res.status).toBe(200);
                expect(await res.json()).toEqual({ jws: m.response });
                m.gone = true;
              }
              break;
            }
          }
        }
      }),
      { numRuns: 150 },
    );
  });

  it('answers 202 once, 409 for the other n-1, delivers the first, then 404 everywhere', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 8 }),
        fc.array(fc.nat(malformedBodies.length - 1), { maxLength: 4 }),
        async (n, badIdx) => {
          const relay = makeRelay();
          const created = await postJson(relay.app, '/v1/challenges', {
            challenge: { nonce: 'n', audience: 'did:jwk:agent', purpose: 'run', expiresAt: relay.now() + 60_000 },
          });
          const id = ((await created.json()) as { id: string }).id;
          const path = `/v1/challenges/${id}/response`;

          // Malformed responses leave the challenge open.
          for (const i of badIdx) {
            expect((await postJson(relay.app, path, malformedBodies[i])).status).toBe(400);
          }
          expect((await relay.app.request(`/v1/challenges/${id}`)).status).toBe(200);

          const statuses: number[] = [];
          for (let i = 0; i < n; i += 1) statuses.push((await postJson(relay.app, path, { jws: `r${i}` })).status);
          expect(statuses[0]).toBe(202);
          expect(statuses.slice(1)).toEqual(Array<number>(n - 1).fill(409));

          const delivered = await relay.app.request(path);
          expect(delivered.status).toBe(200);
          expect(await delivered.json()).toEqual({ jws: 'r0' });

          expect((await relay.app.request(`/v1/challenges/${id}`)).status).toBe(404);
          expect((await postJson(relay.app, path, { jws: 'late' })).status).toBe(404);
          expect((await relay.app.request(path)).status).toBe(404);
        },
      ),
      { numRuns: 100 },
    );
  });
});
