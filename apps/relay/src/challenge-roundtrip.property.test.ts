import { randomFillSync } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import type { Config } from './config.js';

// Feature: guard, Property 1: Stored challenge round trip with unique ids
// **Validates: Requirements 1.1, 1.5, 2.1, 2.4**

const NOW = 1_000_000;
const config: Config = {
  port: 1,
  allowedOrigins: ['https://wallet.example'],
  rateLimitPerMinute: 1_000_000,
  maxChallenges: 1_000,
  maxPolls: 200,
};

const text = fc.string({ minLength: 1, maxLength: 256 });
const challengeArb = fc.record({
  nonce: fc.string({ minLength: 1, maxLength: 128 }),
  audience: text,
  purpose: text,
  expiresAt: fc.integer({ min: NOW + 1, max: NOW + 300_000 }),
});

describe('Property 1: stored challenge round trip with unique ids', () => {
  it('returns well-formed distinct ids and the same challenge on every retrieval', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(challengeArb, { minLength: 1, maxLength: 8 }),
        fc.integer({ min: 1, max: 4 }),
        async (challenges, retrievals) => {
          const app = createApp({
            config,
            clock: () => NOW,
            random: (n) => randomFillSync(new Uint8Array(n)),
            clientAddress: () => '127.0.0.1',
          });
          const ids: string[] = [];
          for (const challenge of challenges) {
            const res = await app.request('/v1/challenges', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ challenge }),
            });
            expect(res.status).toBe(201);
            const { id } = (await res.json()) as { id: string };
            expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
            ids.push(id);
          }
          expect(new Set(ids).size).toBe(ids.length);
          for (let r = 0; r < retrievals; r++) {
            for (const [i, id] of ids.entries()) {
              const res = await app.request(`/v1/challenges/${id}`);
              expect(res.status).toBe(200);
              expect(await res.json()).toEqual({ challenge: challenges[i] });
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
