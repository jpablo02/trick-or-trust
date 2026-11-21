import { Hono } from 'hono';
import type { Context } from 'hono';
import { cors } from 'hono/cors';
import { didToJwk } from '@trick-or-trust/seal';
import type { Challenge } from '@trick-or-trust/seal';
import { ENTRY_LIFETIME_MS, POLL_HOLD_MS } from './constants.js';
import type { Deps } from './deps.js';
import {
  bodyLimitMiddleware,
  createPollRegistry,
  createRateLimiter,
  hasChallengeCapacity,
  rateLimitMiddleware,
  storeFullResponse,
  tooManyPollsResponse,
} from './limits.js';
import { checkPairing, createStore, isWellFormedId, pollOutcome } from './store.js';

/** The Relay never accepts a Challenge that lives longer than this from "now" (Req 1.3). */
const MAX_CHALLENGE_LIFETIME_MS = 300_000;
const MAX_TEXT_LENGTH = 256;

const PAIRING_CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const NOT_FOUND_BODY = { error: 'not_found' } as const;
const NO_STORE = 'no-store';

export interface Relay {
  readonly app: Hono;
  /** Removes expired entries and stale counters. Called per request and by the server timer. */
  purge(now: number): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= MAX_TEXT_LENGTH;
}

/**
 * Field type check for a Challenge, matching the Seal's `Challenge` type
 * (the Seal does not export its validator). Shape only: no verification.
 */
function isChallengeShape(value: unknown): value is Challenge {
  return (
    isRecord(value) &&
    typeof value['nonce'] === 'string' &&
    value['nonce'].length > 0 &&
    isText(value['audience']) &&
    isText(value['purpose']) &&
    typeof value['expiresAt'] === 'number' &&
    Number.isSafeInteger(value['expiresAt']) &&
    value['expiresAt'] >= 0
  );
}

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

const notFound = (c: Context): Response => c.json(NOT_FOUND_BODY, 404);
const bad = (c: Context, code: string): Response => c.json({ error: code }, 400);

/**
 * Relay app factory with a purge handle for the server timer.
 * All environment access is through `deps`.
 */
export function createRelay(deps: Deps): Relay {
  const { config, clock, random, clientAddress } = deps;
  const store = createStore(random);
  const limiter = createRateLimiter(config.rateLimitPerMinute);
  const polls = createPollRegistry(config.maxPolls);
  const allowed = new Set(config.allowedOrigins);
  const corsMiddleware = cors({
    origin: (origin) => (allowed.has(origin) ? origin : null),
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'X-Pairing-Code'],
    maxAge: 600,
  });

  const purge = (now: number): void => {
    store.purge(now);
    limiter.purge(now);
  };

  const app = new Hono();

  // Every response is no-store, including errors and limit rejections (Req 2.6, 4.8).
  app.use('*', async (c, next) => {
    c.header('Cache-Control', NO_STORE);
    await next();
    c.res.headers.set('Cache-Control', NO_STORE);
  });

  // CORS only for exact allow-list matches; otherwise no CORS header is ever emitted (Req 5.8, 5.9).
  app.use('*', (c, next) => {
    const origin = c.req.header('Origin');
    return origin !== undefined && allowed.has(origin) ? corsMiddleware(c, next) : next();
  });

  // Purge at the start of every request, except the response poll: an expired
  // challenge must still answer 410 there (Req 4.5).
  app.use('*', async (c, next) => {
    const isPoll = c.req.method === 'GET' && /^\/v1\/challenges\/[^/]+\/response$/.test(c.req.path);
    if (!isPoll) purge(clock());
    await next();
  });

  app.use('*', rateLimitMiddleware(limiter, clock, clientAddress));
  app.use('*', bodyLimitMiddleware());

  /* ------------------------------- Guard: create ------------------------------ */
  app.post('/v1/challenges', async (c) => {
    const body = await readJson(c);
    if (!isRecord(body) || !isChallengeShape(body['challenge'])) return bad(c, 'malformed_challenge');
    const challenge = body['challenge'];
    const now = clock();
    if (challenge.expiresAt <= now) return bad(c, 'already_expired');
    if (challenge.expiresAt - now > MAX_CHALLENGE_LIFETIME_MS) return bad(c, 'expiry_too_far');
    if (!hasChallengeCapacity(store.challenges.size, config.maxChallenges)) return storeFullResponse(c);
    const id = store.addChallenge(challenge, now);
    return c.json({ id }, 201);
  });

  /* ------------------------------- Wallet: fetch ------------------------------ */
  app.get('/v1/challenges/:id', (c) => {
    const id = c.req.param('id');
    if (!isWellFormedId(id)) return notFound(c);
    const entry = store.getChallenge(id, clock());
    if (entry === undefined || entry.response !== undefined || entry.delivered === true) return notFound(c);
    return c.json({ challenge: entry.challenge });
  });

  /* ------------------------------ Wallet: respond ----------------------------- */
  app.post('/v1/challenges/:id/response', async (c) => {
    const id = c.req.param('id');
    if (!isWellFormedId(id)) return notFound(c);
    const entry = store.getChallenge(id, clock());
    if (entry === undefined || entry.delivered === true) return notFound(c);
    if (entry.response !== undefined) return c.json({ error: 'already_answered' }, 409);
    const body = await readJson(c);
    if (!isRecord(body) || typeof body['jws'] !== 'string' || body['jws'].length === 0) {
      return bad(c, 'malformed_response');
    }
    // Re-read after the await: the entry may have changed while the body streamed in.
    const current = store.getChallenge(id, clock());
    if (current === undefined || current.delivered === true) return notFound(c);
    if (current.response !== undefined) return c.json({ error: 'already_answered' }, 409);
    current.response = body['jws'];
    polls.notify(id);
    return c.body(null, 202);
  });

  /* ------------------------------ Guard: long-poll ---------------------------- */
  app.get('/v1/challenges/:id/response', async (c) => {
    const id = c.req.param('id');
    if (!isWellFormedId(id)) return notFound(c);

    const settle = (): Response | undefined => {
      const now = clock();
      const entry = store.challenges.get(id);
      switch (pollOutcome(entry, now)) {
        case 'unknown':
          return notFound(c);
        case 'expired':
          store.challenges.delete(id);
          return c.json({ error: 'expired' }, 410);
        case 'delivered': {
          const jws = entry?.response;
          if (entry === undefined || jws === undefined) return notFound(c);
          // Delete challenge and response on delivery (Req 3.6).
          store.challenges.delete(id);
          return c.json({ jws });
        }
        case 'wait':
          return undefined;
      }
    };

    const first = settle();
    if (first !== undefined) return first;

    const entry = store.challenges.get(id);
    if (entry === undefined) return notFound(c);
    const now = clock();
    const holdMs = Math.max(
      0,
      Math.min(POLL_HOLD_MS, entry.challenge.expiresAt - now, ENTRY_LIFETIME_MS - (now - entry.createdAt)),
    );
    const held = polls.hold(id, holdMs, c.req.raw.signal);
    if (held === undefined) return tooManyPollsResponse(c);
    const result = await held;
    if (result === 'aborted') return c.body(null, 204);

    return settle() ?? c.body(null, 204);
  });

  /* ------------------------------ Agent: post offer --------------------------- */
  app.post('/v1/bindings', async (c) => {
    const body = await readJson(c);
    if (
      !isRecord(body) ||
      typeof body['agentDid'] !== 'string' ||
      !didToJwk(body['agentDid']).ok ||
      typeof body['pairingCode'] !== 'string' ||
      !PAIRING_CODE_PATTERN.test(body['pairingCode'])
    ) {
      return bad(c, 'malformed_offer');
    }
    const id = store.addBinding(body['agentDid'], body['pairingCode'], clock());
    return c.json({ id }, 201);
  });

  /* ---------------------------- Wallet: post credential ----------------------- */
  app.post('/v1/bindings/:id/credential', async (c) => {
    const id = c.req.param('id');
    if (!isWellFormedId(id)) return notFound(c);
    const entry = store.getBinding(id, clock());
    if (entry === undefined || entry.delivered === true) return notFound(c);
    if (entry.credential !== undefined) return c.json({ error: 'already_delivered' }, 409);
    const body = await readJson(c);
    if (!isRecord(body) || typeof body['credential'] !== 'string' || body['credential'].length === 0) {
      return bad(c, 'malformed_credential');
    }
    // Re-read after the await: the offer may have changed while the body streamed in.
    const current = store.getBinding(id, clock());
    if (current === undefined || current.delivered === true) return notFound(c);
    if (current.credential !== undefined) return c.json({ error: 'already_delivered' }, 409);
    current.credential = body['credential'];
    return c.body(null, 202);
  });

  /* ------------------------------ Agent: poll credential ---------------------- */
  app.get('/v1/bindings/:id/credential', (c) => {
    const id = c.req.param('id');
    if (!isWellFormedId(id)) return notFound(c);
    const entry = store.getBinding(id, clock());
    // Wrong, malformed or missing code: same body as unknown id, nothing changes (Req 6.9).
    if (entry === undefined || entry.delivered === true) return notFound(c);
    if (!checkPairing(entry, c.req.header('X-Pairing-Code'))) return notFound(c);
    const credential = entry.credential;
    if (credential === undefined) return c.body(null, 204);
    // Hand over exactly once, then delete the offer and the credential (Req 6.4).
    store.bindings.delete(id);
    return c.json({ credential });
  });

  app.notFound((c) => notFound(c));
  app.onError((_err, c) => c.json({ error: 'internal_error' }, 500));

  return { app, purge };
}

/** Relay app factory. All environment access is through `deps`. */
export function createApp(deps: Deps): Hono {
  return createRelay(deps).app;
}
