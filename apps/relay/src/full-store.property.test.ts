import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { Hono } from 'hono';
import { createApp } from './app.js';
import type { Config } from './config.js';

// Feature: guard, Property 8: A full store rejects new challenges without eviction
// **Validates: Requirements 5.4**

const START = 1_000_000;

function harness(max: number): Hono {
  let counter = 0;
  const config: Config = {
    port: 1,
    allowedOrigins: [],
    rateLimitPerMinute: 1_000_000,
    maxChallenges: max,
    maxPolls: 10,
  };
  return createApp({
    config,
    clock: () => START,
    random: (n) => {
      counter += 1;
      const out = new Uint8Array(n);
      new DataView(out.buffer).setUint32(0, counter);
      return out;
    },
    clientAddress: () => '127.0.0.1',
  });
}

const post = (app: Hono, body: unknown) =>
  app.request('/v1/challenges', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const challengeFor = (tag: string) => ({
  challenge: { nonce: `n-${tag}`, audience: 'did:jwk:agent', purpose: `run: ${tag}`, expiresAt: START + 60_000 },
});

describe('full store (Property 8)', () => {
  it('rejects the next valid challenge with 503 and keeps every stored entry unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 40 }),
        fc.integer({ min: 1, max: 5 }),
        async (max, extraAttempts) => {
          const app = harness(max);
          const ids: string[] = [];
          for (let i = 0; i < max; i++) {
            const res = await post(app, challengeFor(String(i)));
            expect(res.status).toBe(201);
            ids.push(((await res.json()) as { id: string }).id);
          }
          const before: { status: number; text: string }[] = [];
          for (const id of ids) {
            const r = await app.request(`/v1/challenges/${id}`);
            before.push({ status: r.status, text: await r.text() });
          }

          for (let k = 0; k < extraAttempts; k++) {
            const res = await post(app, challengeFor(`extra-${k}`));
            expect(res.status).toBe(503);
          }

          for (let i = 0; i < ids.length; i++) {
            const r = await app.request(`/v1/challenges/${ids[i]}`);
            expect(r.status).toBe(200);
            expect({ status: r.status, text: await r.text() }).toEqual(before[i]);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
