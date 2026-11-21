// Feature: guard, Property 11: Binding offer lifecycle matches a reference model
// Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7
import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { Hono } from 'hono';
import { jwkToDid } from '@trick-or-trust/seal';
import { createApp } from './app.js';
import type { Config } from './config.js';

const START = 1_000_000;
const LIFETIME_MS = 300_000;
const NOT_FOUND = '{"error":"not_found"}';

const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
const DID = (() => {
  const r = jwkToDid(jwk);
  if (!r.ok) throw new Error('could not build did:jwk');
  return r.value;
})();

const CODES = ['A'.repeat(43), 'B'.repeat(43), 'c-_'.repeat(14) + 'c'];
const WRONG_CODES = ['Z'.repeat(43), 'short', '+'.repeat(43), ''];
const BAD_OFFERS: unknown[] = [
  'nope',
  {},
  { agentDid: DID },
  { pairingCode: CODES[0] },
  { agentDid: 'did:jwk:@@@', pairingCode: CODES[0] },
  { agentDid: DID, pairingCode: 'abc' },
  { agentDid: DID, pairingCode: '+'.repeat(43) },
  { agentDid: 5, pairingCode: CODES[0] },
  [],
];
const BAD_CREDENTIALS: unknown[] = ['nope', {}, { credential: '' }, { credential: 5 }, { credential: null }, []];
const UNKNOWN_IDS = ['x'.repeat(43), 'not-an-id'];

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

type PollCode = { kind: 'right' } | { kind: 'wrong'; idx: number } | { kind: 'missing' };

type Op =
  | { kind: 'offer'; code: number }
  | { kind: 'badOffer'; body: number }
  | { kind: 'deliver'; target: number }
  | { kind: 'badDeliver'; target: number; body: number }
  | { kind: 'poll'; target: number; code: PollCode }
  | { kind: 'unknown'; id: number; action: 'deliver' | 'poll' }
  | { kind: 'advance'; ms: number };

const pollCodeArb: fc.Arbitrary<PollCode> = fc.oneof(
  { weight: 3, arbitrary: fc.constant<PollCode>({ kind: 'right' }) },
  { weight: 2, arbitrary: fc.nat(WRONG_CODES.length - 1).map((idx): PollCode => ({ kind: 'wrong', idx })) },
  { weight: 1, arbitrary: fc.constant<PollCode>({ kind: 'missing' }) },
);

const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('offer' as const), code: fc.nat(CODES.length - 1) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('badOffer' as const), body: fc.nat(BAD_OFFERS.length - 1) }) },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant('deliver' as const), target: fc.nat(20) }) },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant('badDeliver' as const),
      target: fc.nat(20),
      body: fc.nat(BAD_CREDENTIALS.length - 1),
    }),
  },
  {
    weight: 5,
    arbitrary: fc.record({ kind: fc.constant('poll' as const), target: fc.nat(20), code: pollCodeArb }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('unknown' as const),
      id: fc.nat(UNKNOWN_IDS.length - 1),
      action: fc.constantFrom('deliver' as const, 'poll' as const),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant('advance' as const),
      ms: fc.oneof(fc.integer({ min: 0, max: 5_000 }), fc.integer({ min: 0, max: 200_000 })),
    }),
  },
);

interface ModelOffer {
  id: string;
  code: string;
  createdAt: number;
  credential?: string;
  gone: boolean;
}

describe('Property 11: binding offer lifecycle matches a reference model', () => {
  it('agrees with the reference model on every status code and body', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 40 }), async (ops) => {
        const relay = makeRelay();
        const model: ModelOffer[] = [];
        let seq = 0;
        const pick = (t: number): ModelOffer | undefined => (model.length === 0 ? undefined : model[t % model.length]);
        const refresh = (): void => {
          for (const m of model) if (!m.gone && relay.now() - m.createdAt >= LIFETIME_MS) m.gone = true;
        };
        const pollHeaders = (code: PollCode, m: ModelOffer): Record<string, string> => {
          if (code.kind === 'right') return { 'X-Pairing-Code': m.code };
          if (code.kind === 'wrong') return { 'X-Pairing-Code': WRONG_CODES[code.idx] ?? '' };
          return {};
        };

        for (const op of ops) {
          switch (op.kind) {
            case 'advance':
              relay.setNow(relay.now() + op.ms);
              break;
            case 'offer': {
              const code = CODES[op.code] ?? CODES[0]!;
              const res = await postJson(relay.app, '/v1/bindings', { agentDid: DID, pairingCode: code });
              expect(res.status).toBe(201);
              const text = await res.text();
              expect(text).not.toContain(code);
              const id = (JSON.parse(text) as { id: string }).id;
              expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
              expect(model.some((m) => m.id === id)).toBe(false);
              model.push({ id, code, createdAt: relay.now(), gone: false });
              break;
            }
            case 'badOffer': {
              const res = await postJson(relay.app, '/v1/bindings', BAD_OFFERS[op.body]);
              expect(res.status).toBe(400);
              expect(((await res.json()) as Record<string, unknown>)['id']).toBeUndefined();
              break;
            }
            case 'deliver': {
              refresh();
              const m = pick(op.target);
              if (m === undefined) break;
              seq += 1;
              const credential = `cred-${seq}`;
              const res = await postJson(relay.app, `/v1/bindings/${m.id}/credential`, { credential });
              if (m.gone) {
                expect(res.status).toBe(404);
                expect(await res.text()).toBe(NOT_FOUND);
              } else if (m.credential !== undefined) {
                expect(res.status).toBe(409);
              } else {
                expect(res.status).toBe(202);
                m.credential = credential;
              }
              break;
            }
            case 'badDeliver': {
              refresh();
              const m = pick(op.target);
              if (m === undefined) break;
              const res = await postJson(relay.app, `/v1/bindings/${m.id}/credential`, BAD_CREDENTIALS[op.body]);
              if (m.gone) expect(res.status).toBe(404);
              else if (m.credential !== undefined) expect(res.status).toBe(409);
              else expect(res.status).toBe(400);
              break;
            }
            case 'poll': {
              refresh();
              const m = pick(op.target);
              if (m === undefined) break;
              const res = await relay.app.request(`/v1/bindings/${m.id}/credential`, {
                headers: pollHeaders(op.code, m),
              });
              expect(res.headers.get('cache-control')).toBe('no-store');
              if (m.gone || op.code.kind !== 'right') {
                expect(res.status).toBe(404);
                expect(await res.text()).toBe(NOT_FOUND);
              } else if (m.credential === undefined) {
                expect(res.status).toBe(204);
              } else {
                expect(res.status).toBe(200);
                const text = await res.text();
                expect(JSON.parse(text)).toEqual({ credential: m.credential });
                expect(text).not.toContain(m.code);
                m.gone = true;
              }
              break;
            }
            case 'unknown': {
              const id = UNKNOWN_IDS[op.id] ?? 'x'.repeat(43);
              const res =
                op.action === 'deliver'
                  ? await postJson(relay.app, `/v1/bindings/${id}/credential`, { credential: 'c' })
                  : await relay.app.request(`/v1/bindings/${id}/credential`, {
                      headers: { 'X-Pairing-Code': CODES[0]! },
                    });
              expect(res.status).toBe(404);
              expect(await res.text()).toBe(NOT_FOUND);
              break;
            }
          }
        }
      }),
      { numRuns: 200 },
    );
  });
});
