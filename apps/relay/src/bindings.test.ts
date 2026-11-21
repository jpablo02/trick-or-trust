import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import { jwkToDid } from '@trick-or-trust/seal';
import { createApp } from './app.js';
import type { Config } from './config.js';

const CODE = 'P'.repeat(43);
const NOT_FOUND = '{"error":"not_found"}';

const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
const did = (() => {
  const r = jwkToDid(jwk);
  if (!r.ok) throw new Error('did');
  return r.value;
})();

function harness(overrides: Partial<Config> = {}) {
  let now = 1_000_000;
  let counter = 0;
  const config: Config = {
    port: 1,
    allowedOrigins: [],
    rateLimitPerMinute: 10_000,
    maxChallenges: 1000,
    maxPolls: 200,
    ...overrides,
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
  return { app, advance: (ms: number) => (now += ms) };
}

const post = (app: Hono, path: string, body: unknown) =>
  app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

const poll = (app: Hono, id: string, code?: string) =>
  app.request(`/v1/bindings/${id}/credential`, code === undefined ? {} : { headers: { 'X-Pairing-Code': code } });

async function offer(app: Hono): Promise<string> {
  const res = await post(app, '/v1/bindings', { agentDid: did, pairingCode: CODE });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

describe('POST /v1/bindings', () => {
  it('stores an offer, returns a 43-character id and never the pairing code', async () => {
    const { app } = harness();
    const res = await post(app, '/v1/bindings', { agentDid: did, pairingCode: CODE });
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(JSON.parse(text).id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(text).not.toContain(CODE);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it.each([
    ['not json', 'nope'],
    ['no fields', {}],
    ['missing code', { agentDid: did }],
    ['missing did', { pairingCode: CODE }],
    ['malformed did', { agentDid: 'did:jwk:@@@', pairingCode: CODE }],
    ['short code', { agentDid: did, pairingCode: 'abc' }],
    ['bad code characters', { agentDid: did, pairingCode: '+'.repeat(43) }],
  ])('rejects %s with 400 and stores nothing', async (_n, body) => {
    const { app } = harness();
    const res = await post(app, '/v1/bindings', body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'malformed_offer' });
  });

  it('answers 413 for a body over 8,192 bytes', async () => {
    const { app } = harness();
    expect((await post(app, '/v1/bindings', 'x'.repeat(8193))).status).toBe(413);
  });
});

describe('binding credential delivery', () => {
  it('polls 204 until a credential arrives, delivers it once, then 404', async () => {
    const { app } = harness();
    const id = await offer(app);
    const empty = await poll(app, id, CODE);
    expect(empty.status).toBe(204);
    expect(await empty.text()).toBe('');
    expect((await poll(app, id, CODE)).status).toBe(204);

    const stored = await post(app, `/v1/bindings/${id}/credential`, { credential: 'cred.value' });
    expect(stored.status).toBe(202);

    const res = await poll(app, id, CODE);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ credential: 'cred.value' });
    expect(text).not.toContain(CODE);
    expect(res.headers.get('cache-control')).toBe('no-store');

    expect((await poll(app, id, CODE)).status).toBe(404);
    expect((await post(app, `/v1/bindings/${id}/credential`, { credential: 'x' })).status).toBe(404);
  });

  it('answers 409 to a second credential and keeps the first', async () => {
    const { app } = harness();
    const id = await offer(app);
    await post(app, `/v1/bindings/${id}/credential`, { credential: 'first' });
    const second = await post(app, `/v1/bindings/${id}/credential`, { credential: 'second' });
    expect(second.status).toBe(409);
    expect(await (await poll(app, id, CODE)).json()).toEqual({ credential: 'first' });
  });

  it('answers 400 to a bad credential body and keeps the offer open', async () => {
    const { app } = harness();
    const id = await offer(app);
    for (const body of ['nope', {}, { credential: '' }, { credential: 5 }]) {
      expect((await post(app, `/v1/bindings/${id}/credential`, body)).status).toBe(400);
    }
    expect((await poll(app, id, CODE)).status).toBe(204);
    expect((await post(app, `/v1/bindings/${id}/credential`, { credential: 'ok' })).status).toBe(202);
  });

  it('answers the same 404 body for unknown, malformed and expired ids', async () => {
    const { app, advance } = harness();
    const id = await offer(app);
    advance(300_000);
    const bodies: string[] = [];
    for (const target of [id, 'A'.repeat(43), 'short']) {
      const get = await poll(app, target, CODE);
      expect(get.status).toBe(404);
      bodies.push(await get.text());
      const put = await post(app, `/v1/bindings/${target}/credential`, { credential: 'x' });
      expect(put.status).toBe(404);
      bodies.push(await put.text());
    }
    expect(new Set(bodies)).toEqual(new Set([NOT_FOUND]));
  });

  it('answers a missing, malformed or wrong code with the unknown-id 404 and changes nothing', async () => {
    const { app } = harness();
    const id = await offer(app);
    await post(app, `/v1/bindings/${id}/credential`, { credential: 'secret.cred' });
    const unknown = await (await poll(app, 'A'.repeat(43), CODE)).text();
    for (const code of [undefined, '', 'short', 'Q'.repeat(43), 'Q'.repeat(44), '+'.repeat(43)]) {
      const res = await poll(app, id, code);
      expect(res.status).toBe(404);
      const text = await res.text();
      expect(text).toBe(unknown);
      expect(text).not.toContain('secret.cred');
    }
    // The credential is still there for the right code.
    expect(await (await poll(app, id, CODE)).json()).toEqual({ credential: 'secret.cred' });
  });

  it('ignores a pairing code in the query string', async () => {
    const { app } = harness();
    const id = await offer(app);
    expect((await app.request(`/v1/bindings/${id}/credential?code=${CODE}`)).status).toBe(404);
    expect((await app.request(`/v1/bindings/${id}/credential?pairingCode=${CODE}`)).status).toBe(404);
  });

  it('applies the rate limit and no-store to binding routes', async () => {
    const { app } = harness({ rateLimitPerMinute: 1 });
    await post(app, '/v1/bindings', { agentDid: did, pairingCode: CODE });
    const res = await post(app, '/v1/bindings', { agentDid: did, pairingCode: CODE });
    expect(res.status).toBe(429);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
