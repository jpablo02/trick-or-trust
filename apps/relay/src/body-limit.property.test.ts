import { generateKeyPairSync } from 'node:crypto';
import fc from 'fast-check';
import { jwkToDid } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import type { Config } from './config.js';

// Feature: guard, Property 6: Body size limit boundary on every route
// **Validates: Requirements 5.1, 5.2, 6.8, 20.9**
// Also covers Requirement 20.9(c).

const NOW = 1_000_000;
const LIMIT = 8_192;
const encoder = new TextEncoder();
const byteLength = (s: string): number => encoder.encode(s).length;

const AGENT_DID = (() => {
  const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
  const r = jwkToDid(jwk);
  if (!r.ok) throw new Error('could not build did');
  return r.value;
})();
const PAIRING_CODE = 'A'.repeat(43);

function makeApp() {
  let counter = 0;
  const config: Config = {
    port: 1,
    allowedOrigins: [],
    rateLimitPerMinute: 10_000,
    maxChallenges: 1,
    maxPolls: 200,
  };
  const app = createApp({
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
  return { app, ids: () => counter };
}
type App = ReturnType<typeof makeApp>['app'];

const send = (app: App, path: string, body: string | Uint8Array) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body });

const validChallenge = { nonce: 'n-1', audience: 'did:jwk:agent', purpose: 'run: ls', expiresAt: NOW + 60_000 };

type RouteName = 'challenge' | 'response' | 'offer' | 'credential';
interface Route {
  name: RouteName;
  /** Base JSON object the route accepts. */
  base: Record<string, unknown>;
  successStatus: number;
  /** Prepares state and returns the path to post to. */
  prepare(app: App): Promise<string>;
}

const routes: Route[] = [
  {
    name: 'challenge',
    base: { challenge: validChallenge },
    successStatus: 201,
    prepare: async () => '/v1/challenges',
  },
  {
    name: 'response',
    base: { jws: 'a.b.c' },
    successStatus: 202,
    prepare: async (app) => {
      const res = await send(app, '/v1/challenges', JSON.stringify({ challenge: validChallenge }));
      const { id } = (await res.json()) as { id: string };
      return `/v1/challenges/${id}/response`;
    },
  },
  {
    name: 'offer',
    base: { agentDid: AGENT_DID, pairingCode: PAIRING_CODE },
    successStatus: 201,
    prepare: async () => '/v1/bindings',
  },
  {
    name: 'credential',
    base: { credential: 'a.b.c' },
    successStatus: 202,
    prepare: async (app) => {
      const res = await send(app, '/v1/bindings', JSON.stringify({ agentDid: AGENT_DID, pairingCode: PAIRING_CODE }));
      const { id } = (await res.json()) as { id: string };
      return `/v1/bindings/${id}/credential`;
    },
  },
];

const route = fc.constantFrom(...routes);

/** Valid JSON for the route whose UTF-8 length is exactly `n`, or filler when `n` is too small. */
function bodyOfLength(r: Route, n: number): { text: string; wellFormed: boolean } {
  const withPad = (pad: string) => JSON.stringify({ ...r.base, pad });
  const overhead = byteLength(withPad(''));
  if (n < overhead) return { text: 'x'.repeat(n), wellFormed: false };
  const text = withPad('x'.repeat(n - overhead));
  return { text, wellFormed: true };
}

/** Lengths concentrated around the limit, plus a wide range. */
const length = fc.oneof(
  { weight: 4, arbitrary: fc.integer({ min: LIMIT - 3, max: LIMIT + 3 }) },
  { weight: 2, arbitrary: fc.integer({ min: 0, max: LIMIT * 3 }) },
);

/** Confirms the oversized request stored nothing, by using the route normally afterwards. */
async function expectNothingStored(r: Route, app: App, path: string, idsBefore: number, ids: () => number) {
  // No id was drawn by the rejected request.
  expect(ids()).toBe(idsBefore);
  const good = await send(app, path, JSON.stringify(r.base));
  // 201/202 (not 409 or 503) means no earlier data was stored for this route.
  expect(good.status).toBe(r.successStatus);
}

describe('Property 6: body size limit boundary on every route', () => {
  it('answers 413 and stores nothing above 8,192 bytes; never 413 at or below', async () => {
    await fc.assert(
      fc.asyncProperty(route, length, async (r, n) => {
        const { app, ids } = makeApp();
        const path = await r.prepare(app);
        const idsBefore = ids();
        const { text, wellFormed } = bodyOfLength(r, n);
        expect(byteLength(text)).toBe(n);

        const res = await send(app, path, text);
        if (n > LIMIT) {
          expect(res.status).toBe(413);
          expect(res.headers.get('cache-control')).toBe('no-store');
          await expectNothingStored(r, app, path, idsBefore, ids);
        } else {
          expect(res.status).not.toBe(413);
          // Invalid JSON or wrong shape is a 400; a valid padded body is accepted.
          expect(res.status).toBe(wellFormed ? r.successStatus : 400);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('counts bytes, not characters: multi-byte bodies above 8,192 bytes get 413', async () => {
    await fc.assert(
      fc.asyncProperty(route, fc.integer({ min: LIMIT / 2 + 1, max: LIMIT }), async (r, chars) => {
        const { app, ids } = makeApp();
        const path = await r.prepare(app);
        const idsBefore = ids();
        const text = JSON.stringify({ ...r.base, pad: 'é'.repeat(chars) });
        expect(byteLength(text)).toBeGreaterThan(LIMIT);

        const res = await send(app, path, text);
        expect(res.status).toBe(413);
        await expectNothingStored(r, app, path, idsBefore, ids);
      }),
      { numRuns: 100 },
    );
  });

  it('answers 413 from the declared Content-Length without storing anything', async () => {
    await fc.assert(
      fc.asyncProperty(route, fc.integer({ min: LIMIT + 1, max: LIMIT * 4 }), async (r, n) => {
        const { app, ids } = makeApp();
        const path = await r.prepare(app);
        const idsBefore = ids();
        const { text } = bodyOfLength(r, n);
        const res = await app.request(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': String(n) },
          body: text,
        });
        expect(res.status).toBe(413);
        await expectNothingStored(r, app, path, idsBefore, ids);
      }),
      { numRuns: 100 },
    );
  });
});
