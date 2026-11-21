import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import type { Config } from './config.js';

// Feature: guard, Property 2: Invalid challenges are rejected without side effects
// **Validates: Requirements 1.2, 1.3, 1.4, 1.7**

const NOW = 1_000_000;
const MAX_LIFETIME_MS = 300_000;
const FIELDS = ['nonce', 'audience', 'purpose', 'expiresAt'] as const;
type Field = (typeof FIELDS)[number];

function makeApp() {
  let counter = 0;
  const config: Config = {
    port: 1,
    allowedOrigins: [],
    rateLimitPerMinute: 10_000,
    // Room for exactly two entries: one seed and one probe.
    maxChallenges: 2,
    maxPolls: 200,
  };
  return createApp({
    config,
    clock: () => NOW,
    random: (n) => {
      counter += 1;
      const out = new Uint8Array(n);
      new DataView(out.buffer).setUint32(0, counter);
      return out;
    },
    clientAddress: () => '127.0.0.1',
  });
}

type App = ReturnType<typeof makeApp>;

const post = (app: App, body: unknown) =>
  app.request('/v1/challenges', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const valid = (expiresAt = NOW + 60_000) => ({
  nonce: 'n-1',
  audience: 'did:jwk:agent',
  purpose: 'run: ls',
  expiresAt,
});

const wrongValue = fc.oneof(
  fc.constant(null),
  fc.boolean(),
  fc.integer(),
  fc.string(),
  fc.array(fc.integer(), { maxLength: 3 }),
  fc.constant({}),
);

const invalidChallenge: fc.Arbitrary<unknown> = fc.oneof(
  // Missing field.
  fc.constantFrom(...FIELDS).map((f: Field) => {
    const c: Record<string, unknown> = valid();
    delete c[f];
    return c;
  }),
  // Wrongly typed field.
  fc
    .tuple(fc.constantFrom(...FIELDS), wrongValue)
    .filter(([f, v]) => (f === 'expiresAt' ? typeof v !== 'number' : typeof v !== 'string'))
    .map(([f, v]) => ({ ...valid(), [f]: v })),
  // Expiry too far ahead.
  fc.integer({ min: MAX_LIFETIME_MS + 1, max: 10_000_000_000 }).map((d) => valid(NOW + d)),
  // Expiry at or before now.
  fc.integer({ min: 0, max: NOW }).map((e) => valid(e)),
);

describe('Property 2: invalid challenges are rejected without side effects', () => {
  it('answers 400 with no id and stores nothing', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(invalidChallenge, { minLength: 1, maxLength: 5 }), async (bad) => {
        const app = makeApp();
        const seed = await post(app, { challenge: valid() });
        expect(seed.status).toBe(201);
        const seedId = ((await seed.json()) as { id: string }).id;

        for (const challenge of bad) {
          const res = await post(app, { challenge });
          expect(res.status).toBe(400);
          const json = (await res.json()) as Record<string, unknown>;
          expect(json).not.toHaveProperty('id');
        }

        // Store still holds exactly the seed: the seed is readable and one slot of two remains free.
        const fetched = await app.request(`/v1/challenges/${seedId}`);
        expect(fetched.status).toBe(200);
        expect(await fetched.json()).toEqual({ challenge: valid() });
        const probe = await post(app, { challenge: valid() });
        expect(probe.status).toBe(201);
      }),
      { numRuns: 100 },
    );
  });

  it('accepts the boundary: expiry exactly 300,000 ms ahead', async () => {
    const res = await post(makeApp(), { challenge: valid(NOW + MAX_LIFETIME_MS) });
    expect(res.status).toBe(201);
  });
});
