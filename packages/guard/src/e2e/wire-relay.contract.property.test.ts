// Contract test (scenario 10): the Guard wire validators and the real Relay (createApp, in process)
// agree. Everything the wire module accepts and the Seal can back is accepted by the Relay, and
// everything the wire module rejects is rejected by the Relay. The wire shape checks are intentionally
// looser than the Relay where the Seal or the Relay own the deeper check (Challenge fields, DID
// syntax), so those directions are one-way: wire reject => Relay reject.
// **Validates: Requirements 1.2, 6.2, 22.3**
import { randomBytes } from 'node:crypto';
import { createApp } from '@trick-or-trust/relay';
import { createChallenge, didToJwk } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { agentKey } from '../testing/keys.js';
import {
  isChallengeId,
  isOfferId,
  isPairingCode,
  isPostChallengeBody,
  isPostCredentialBody,
  isPostOfferBody,
  isPostResponseBody,
} from '../wire/index.js';

type Hono = ReturnType<typeof createApp>;
const NOW = 1_700_000_000_000;
const ORIGIN = 'http://localhost:8787';
const JSON_HEADERS = { 'content-type': 'application/json' };
const RUNS = { numRuns: 60 };

function newRelay(): Hono {
  return createApp({
    config: { port: 8787, allowedOrigins: [], rateLimitPerMinute: 1_000_000, maxChallenges: 100_000, maxPolls: 1000 },
    clock: () => NOW,
    random: (n) => new Uint8Array(randomBytes(n)),
    clientAddress: () => '127.0.0.1',
  });
}

async function send(
  app: Hono,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: unknown }> {
  const init: RequestInit = { method, headers: { ...(body === undefined ? {} : JSON_HEADERS), ...headers } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await app.fetch(new Request(`${ORIGIN}${path}`, init));
  const text = await res.text();
  let json: unknown;
  try {
    json = text === '' ? undefined : JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, json };
}

const idOf = (json: unknown): unknown => (json as { id?: unknown } | undefined)?.id;
const freshChallenge = () => {
  const made = createChallenge({ audience: 'guard', purpose: 'contract', lifetimeSeconds: 60 }, { clock: () => NOW });
  if (!made.ok) throw new Error(`createChallenge failed: ${made.reason}`);
  return made.value;
};
const code = (): string => randomBytes(32).toString('base64url');

async function openChallenge(app: Hono): Promise<string> {
  const res = await send(app, 'POST', '/v1/challenges', { challenge: freshChallenge() });
  expect(res.status).toBe(201);
  return idOf(res.json) as string;
}

async function openOffer(app: Hono): Promise<{ id: string; pairingCode: string }> {
  const agent = await agentKey();
  const pairingCode = code();
  const res = await send(app, 'POST', '/v1/bindings', { agentDid: agent.did, pairingCode });
  expect(res.status).toBe(201);
  return { id: idOf(res.json) as string, pairingCode };
}

/** Arbitrary JSON, plus values shaped like the real bodies with one field broken. */
const anyJson = fc.jsonValue();
const oddStrings = fc.oneof(fc.string(), fc.constant(''), fc.constant(' '), fc.stringMatching(/^[A-Za-z0-9_-]{0,60}$/));

describe('wire and Relay contract', () => {
  describe('id and pairing code format', () => {
    it('ids issued by the Relay satisfy the wire id validators', async () => {
      const app = newRelay();
      for (let i = 0; i < 20; i += 1) {
        expect(isChallengeId(await openChallenge(app))).toBe(true);
        expect(isOfferId((await openOffer(app)).id)).toBe(true);
      }
    });

    it('pairing code format: wire and Relay accept and reject the same strings', async () => {
      const agent = await agentKey();
      const app = newRelay();
      const candidates = fc.oneof(
        oddStrings,
        fc.uint8Array({ minLength: 0, maxLength: 64 }).map((b) => Buffer.from(b).toString('base64url')),
        fc.uint8Array({ minLength: 32, maxLength: 32 }).map((b) => Buffer.from(b).toString('base64url')),
        fc.uint8Array({ minLength: 32, maxLength: 32 }).map((b) => Buffer.from(b).toString('base64')),
      );
      await fc.assert(
        fc.asyncProperty(candidates, async (pairingCode) => {
          const res = await send(app, 'POST', '/v1/bindings', { agentDid: agent.did, pairingCode });
          expect(res.status).toBe(isPairingCode(pairingCode) ? 201 : 400);
        }),
        RUNS,
      );
    });

    it('a code the Agent_CLI generates (32 random bytes, base64url) is accepted by both', async () => {
      const app = newRelay();
      const agent = await agentKey();
      for (let i = 0; i < 20; i += 1) {
        const pairingCode = code();
        expect(isPairingCode(pairingCode)).toBe(true);
        expect((await send(app, 'POST', '/v1/bindings', { agentDid: agent.did, pairingCode })).status).toBe(201);
      }
    });

    it('malformed ids never reach an entry and never fail with a server error on any route', async () => {
      const app = newRelay();
      const realId = await openChallenge(app);
      await fc.assert(
        fc.asyncProperty(oddStrings, async (raw) => {
          fc.pre(!isChallengeId(raw));
          const id = encodeURIComponent(raw);
          fc.pre(id !== '');
          for (const [method, path] of [
            ['GET', `/v1/challenges/${id}`],
            ['GET', `/v1/challenges/${id}/response`],
            ['GET', `/v1/bindings/${id}/credential`],
          ] as const) {
            const res = await send(app, method, path, undefined, { 'x-pairing-code': code() });
            expect(res.status).toBe(404);
          }
          expect((await send(app, 'POST', `/v1/challenges/${id}/response`, { jws: 'a.b.c' })).status).toBe(404);
          expect((await send(app, 'POST', `/v1/bindings/${id}/credential`, { credential: 'x' })).status).toBe(404);
        }),
        RUNS,
      );
      // The real entry is untouched.
      expect((await send(app, 'GET', `/v1/challenges/${realId}`)).status).toBe(200);
    });

    it('a well-formed id built from the wire format routes to its entry', async () => {
      const app = newRelay();
      const id = await openChallenge(app);
      expect(isChallengeId(id)).toBe(true);
      const res = await send(app, 'GET', `/v1/challenges/${id}`);
      expect(res.status).toBe(200);
      expect(isPostChallengeBody(res.json)).toBe(true);
    });
  });

  describe('POST /v1/challenges', () => {
    it('a body built by wire is accepted and the answer carries a valid id', async () => {
      const app = newRelay();
      const body = { challenge: freshChallenge() };
      expect(isPostChallengeBody(body)).toBe(true);
      const res = await send(app, 'POST', '/v1/challenges', body);
      expect(res.status).toBe(201);
      expect(isChallengeId(idOf(res.json))).toBe(true);
    });

    it('everything the wire rejects, the Relay rejects with 400', async () => {
      const app = newRelay();
      await fc.assert(
        fc.asyncProperty(anyJson, async (body) => {
          fc.pre(!isPostChallengeBody(body));
          expect((await send(app, 'POST', '/v1/challenges', body)).status).toBe(400);
        }),
        RUNS,
      );
    });

    it('the relay stays stricter than the wire for challenge fields (shape only on the wire)', async () => {
      const app = newRelay();
      const body = { challenge: { nonce: '', audience: 'a', purpose: 'p', expiresAt: NOW + 1000 } };
      expect(isPostChallengeBody(body)).toBe(true);
      expect((await send(app, 'POST', '/v1/challenges', body)).status).toBe(400);
    });
  });

  describe('POST /v1/challenges/:id/response', () => {
    it('a body built by wire is accepted (202)', async () => {
      await fc.assert(
        fc.asyncProperty(fc.string({ minLength: 1 }), async (jws) => {
          const app = newRelay();
          const id = await openChallenge(app);
          expect(isPostResponseBody({ jws })).toBe(true);
          expect((await send(app, 'POST', `/v1/challenges/${id}/response`, { jws })).status).toBe(202);
        }),
        { numRuns: 25 },
      );
    });

    it('a decline body { jws } is accepted unchanged and the Relay hands it back opaquely', async () => {
      const header = Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'ttt-challenge-decline+jws' })).toString('base64url');
      await fc.assert(
        fc.asyncProperty(fc.stringMatching(/^[A-Za-z0-9_-]{1,80}$/), fc.stringMatching(/^[A-Za-z0-9_-]{1,40}$/), async (payload, sig) => {
          const app = newRelay();
          const id = await openChallenge(app);
          const jws = `${header}.${payload}.${sig}`;
          expect(isPostResponseBody({ jws })).toBe(true);
          expect((await send(app, 'POST', `/v1/challenges/${id}/response`, { jws })).status).toBe(202);
          const polled = await send(app, 'GET', `/v1/challenges/${id}/response`);
          expect(polled.status).toBe(200);
          expect(polled.json).toEqual({ jws });
        }),
        { numRuns: 20 },
      );
    });

    it('a second answer (for example an approval after a decline) is refused before it is collected', async () => {
      const app = newRelay();
      const id = await openChallenge(app);
      expect((await send(app, 'POST', `/v1/challenges/${id}/response`, { jws: 'a.b.c' })).status).toBe(202);
      expect((await send(app, 'POST', `/v1/challenges/${id}/response`, { jws: 'd.e.f' })).status).toBe(409);
      expect((await send(app, 'GET', `/v1/challenges/${id}/response`)).json).toEqual({ jws: 'a.b.c' });
    });

    it('everything the wire rejects, the Relay rejects with 400', async () => {
      const app = newRelay();
      const id = await openChallenge(app);
      await fc.assert(
        fc.asyncProperty(anyJson, async (body) => {
          fc.pre(!isPostResponseBody(body));
          expect((await send(app, 'POST', `/v1/challenges/${id}/response`, body)).status).toBe(400);
        }),
        RUNS,
      );
    });
  });

  describe('POST /v1/bindings', () => {
    it('everything the wire rejects, the Relay rejects with 400', async () => {
      const agent = await agentKey();
      const app = newRelay();
      const field = (valid: unknown) => fc.oneof(fc.constant(valid), anyJson, oddStrings);
      const bodies = fc.oneof(
        anyJson,
        fc.record({ agentDid: field(agent.did), pairingCode: field(code()) }, { requiredKeys: [] }),
      );
      await fc.assert(
        fc.asyncProperty(bodies, async (body) => {
          fc.pre(!isPostOfferBody(body));
          expect((await send(app, 'POST', '/v1/bindings', body)).status).toBe(400);
        }),
        RUNS,
      );
    });

    it('a wire-valid body with a DID the Seal accepts is accepted (201) and yields a valid offer id', async () => {
      const agent = await agentKey();
      const app = newRelay();
      const body = { agentDid: agent.did, pairingCode: code() };
      expect(isPostOfferBody(body)).toBe(true);
      expect(didToJwk(body.agentDid).ok).toBe(true);
      const res = await send(app, 'POST', '/v1/bindings', body);
      expect(res.status).toBe(201);
      expect(isOfferId(idOf(res.json))).toBe(true);
    });

    it('a wire-valid body with a DID the Seal rejects is still rejected by the Relay', async () => {
      const app = newRelay();
      const body = { agentDid: 'did:jwk:not-a-key', pairingCode: code() };
      expect(isPostOfferBody(body)).toBe(true);
      expect((await send(app, 'POST', '/v1/bindings', body)).status).toBe(400);
    });
  });

  describe('POST /v1/bindings/:id/credential and the pairing poll', () => {
    it('a body built by wire is accepted (202) and the owner of the code gets it once', async () => {
      const app = newRelay();
      const { id, pairingCode } = await openOffer(app);
      const body = { credential: 'eyJhbGciOiJFUzI1NiJ9.e30.sig~' };
      expect(isPostCredentialBody(body)).toBe(true);
      expect((await send(app, 'POST', `/v1/bindings/${id}/credential`, body)).status).toBe(202);
      const poll = await send(app, 'GET', `/v1/bindings/${id}/credential`, undefined, { 'x-pairing-code': pairingCode });
      expect(poll.status).toBe(200);
      expect(isPostCredentialBody(poll.json)).toBe(true);
      expect((await send(app, 'GET', `/v1/bindings/${id}/credential`, undefined, { 'x-pairing-code': pairingCode })).status).toBe(404);
    });

    it('everything the wire rejects, the Relay rejects with 400', async () => {
      const app = newRelay();
      const { id } = await openOffer(app);
      await fc.assert(
        fc.asyncProperty(anyJson, async (body) => {
          fc.pre(!isPostCredentialBody(body));
          expect((await send(app, 'POST', `/v1/bindings/${id}/credential`, body)).status).toBe(400);
        }),
        RUNS,
      );
    });

    it('a pairing code the wire rejects never retrieves a credential', async () => {
      const app = newRelay();
      const { id } = await openOffer(app);
      await send(app, 'POST', `/v1/bindings/${id}/credential`, { credential: 'x~' });
      await fc.assert(
        fc.asyncProperty(oddStrings, async (wrong) => {
          fc.pre(!isPairingCode(wrong));
          const headerSafe = /^[\x21-\x7e]*$/.test(wrong);
          fc.pre(headerSafe);
          const res = await send(app, 'GET', `/v1/bindings/${id}/credential`, undefined, { 'x-pairing-code': wrong });
          expect(res.status).toBe(404);
        }),
        RUNS,
      );
    });
  });
});
