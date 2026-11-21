// Feature: guard, Property 49: A Binding poll without the right pairing code gets nothing
// **Validates: Requirements 6.9, 6.10, 20.18**
import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { Hono } from 'hono';
import { jwkToDid } from '@trick-or-trust/seal';
import { createApp } from './app.js';
import type { Config } from './config.js';

const NOT_FOUND = '{"error":"not_found"}';
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'.split('');

const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
const did = (() => {
  const r = jwkToDid(jwk);
  if (!r.ok) throw new Error('did');
  return r.value;
})();

function harness() {
  let counter = 0;
  const config: Config = {
    port: 1,
    allowedOrigins: [],
    rateLimitPerMinute: 1_000_000,
    maxChallenges: 1000,
    maxPolls: 200,
  };
  return createApp({
    config,
    clock: () => 1_000_000,
    random: (n) => {
      counter += 1;
      const out = new Uint8Array(n);
      new DataView(out.buffer).setUint32(0, counter);
      return out;
    },
    clientAddress: () => '127.0.0.1',
  });
}

const post = (app: Hono, path: string, body: unknown) =>
  app.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const codeArb = fc
  .array(fc.constantFrom(...ALPHABET), { minLength: 43, maxLength: 43 })
  .map((a) => a.join(''));

/** A header value as the poll would send it: missing, malformed, or well-formed but different. */
type Attempt =
  | { kind: 'missing' }
  | { kind: 'empty' }
  | { kind: 'text'; value: string }
  | { kind: 'wrongCode'; value: string }
  | { kind: 'repeated'; first: string; second: string }
  | { kind: 'truncated'; cut: number }
  | { kind: 'extended'; extra: string };

const printable = fc.string({ minLength: 1, maxLength: 80, unit: fc.integer({ min: 0x21, max: 0x7e }).map((n) => String.fromCharCode(n)) });

const attemptArb: fc.Arbitrary<Attempt> = fc.oneof(
  fc.constant<Attempt>({ kind: 'missing' }),
  fc.constant<Attempt>({ kind: 'empty' }),
  printable.map<Attempt>((value) => ({ kind: 'text', value })),
  codeArb.map<Attempt>((value) => ({ kind: 'wrongCode', value })),
  fc.record({ first: codeArb, second: codeArb }).map<Attempt>((r) => ({ kind: 'repeated', ...r })),
  fc.integer({ min: 0, max: 42 }).map<Attempt>((cut) => ({ kind: 'truncated', cut })),
  fc.string({ minLength: 1, maxLength: 5, unit: fc.constantFrom(...ALPHABET) }).map<Attempt>((extra) => ({ kind: 'extended', extra })),
);

/** Builds the poll headers, or undefined when the attempt happens to equal the real code. */
function headersFor(a: Attempt, code: string): Headers | undefined {
  const h = new Headers();
  switch (a.kind) {
    case 'missing':
      return h;
    case 'empty':
      h.set('X-Pairing-Code', '');
      return h;
    case 'text':
      if (a.value === code) return undefined;
      h.set('X-Pairing-Code', a.value);
      return h;
    case 'wrongCode':
      if (a.value === code) return undefined;
      h.set('X-Pairing-Code', a.value);
      return h;
    case 'repeated':
      // Two header lines, even when one of them is the right code.
      h.append('X-Pairing-Code', a.first);
      h.append('X-Pairing-Code', code);
      return h;
    case 'truncated':
      h.set('X-Pairing-Code', code.slice(0, a.cut));
      return h;
    case 'extended':
      h.set('X-Pairing-Code', code + a.extra);
      return h;
  }
}

describe('Binding poll pairing check (Property 49)', () => {
  it('a poll without the right header answers the unknown-id 404 and changes nothing', async () => {
    await fc.assert(
      fc.asyncProperty(
        codeArb,
        fc.boolean(),
        fc.array(attemptArb, { minLength: 1, maxLength: 4 }),
        fc.constantFrom('header-only', 'path', 'query', 'both-path-query'),
        async (code, withCredential, attempts, placement) => {
          const app = harness();
          const created = await post(app, '/v1/bindings', { agentDid: did, pairingCode: code });
          expect(created.status).toBe(201);
          const id = ((await created.json()) as { id: string }).id;
          if (withCredential) {
            expect((await post(app, `/v1/bindings/${id}/credential`, { credential: 'cred.value.x' })).status).toBe(202);
          }
          const unknown = await app.request(`/v1/bindings/${'A'.repeat(43)}/credential`, {
            headers: { 'X-Pairing-Code': code },
          });
          expect(unknown.status).toBe(404);
          expect(await unknown.text()).toBe(NOT_FOUND);

          const expectRejected = async (res: Response): Promise<void> => {
            expect(res.status).toBe(404);
            expect(await res.text()).toBe(NOT_FOUND);
          };

          for (const attempt of attempts) {
            const headers = headersFor(attempt, code);
            if (headers === undefined) continue;
            await expectRejected(await app.request(`/v1/bindings/${id}/credential`, { headers }));
          }

          // The code in the path or query string never counts, with no header at all.
          if (placement === 'path' || placement === 'both-path-query') {
            await expectRejected(await app.request(`/v1/bindings/${id}/credential/${code}`));
            await expectRejected(await app.request(`/v1/bindings/${code}/credential`));
          }
          if (placement === 'query' || placement === 'both-path-query') {
            await expectRejected(await app.request(`/v1/bindings/${id}/credential?code=${code}`));
            await expectRejected(await app.request(`/v1/bindings/${id}/credential?pairingCode=${code}`));
            await expectRejected(await app.request(`/v1/bindings/${id}/credential?X-Pairing-Code=${code}`));
          }

          // Nothing changed: the right header still gets the credential, once.
          const ok = await app.request(`/v1/bindings/${id}/credential`, { headers: { 'X-Pairing-Code': code } });
          if (withCredential) {
            expect(ok.status).toBe(200);
            expect(await ok.json()).toEqual({ credential: 'cred.value.x' });
            await expectRejected(await app.request(`/v1/bindings/${id}/credential`, { headers: { 'X-Pairing-Code': code } }));
          } else {
            expect(ok.status).toBe(204);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('a failed poll never leaks the stored credential or the code in its response', async () => {
    await fc.assert(
      fc.asyncProperty(codeArb, codeArb, async (code, other) => {
        fc.pre(code !== other);
        const app = harness();
        const created = await post(app, '/v1/bindings', { agentDid: did, pairingCode: code });
        const id = ((await created.json()) as { id: string }).id;
        await post(app, `/v1/bindings/${id}/credential`, { credential: 'secret.cred.value' });
        const res = await app.request(`/v1/bindings/${id}/credential`, { headers: { 'X-Pairing-Code': other } });
        const text = await res.text();
        expect(res.status).toBe(404);
        expect(text).toBe(NOT_FOUND);
        expect(text).not.toContain('secret');
        expect(text).not.toContain(code);
      }),
      { numRuns: 100 },
    );
  });
});
