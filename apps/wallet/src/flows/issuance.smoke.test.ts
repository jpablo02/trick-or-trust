import { describe, expect, it } from 'vitest';
import { generateProtectedKey, ownerDidFromJwk } from '../key-protection.js';
import { MemoryKeyStore } from '../store/memory-store.js';
import type { PasskeyRecord } from '../store/types.js';
import type { UnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import { runIssuance } from './issuance.js';
import type { IssuanceDeps } from './issuance.js';
import { PRE_AUTHORIZED_GRANT, parseOffer } from './offer.js';

const NOW = 1_793_448_000_000;
const ISSUER = 'https://registry.test';

async function setup(allow: boolean, routes: Record<string, (init: RequestInit) => Response>) {
  const store = new MemoryKeyStore();
  const key = await generateProtectedKey('policy');
  const did = ownerDidFromJwk(key.publicJwk);
  const passkey: PasskeyRecord = { credentialId: new Uint8Array([1]), rpId: 'w.test', mode: 'policy', prfSupported: false };
  await store.createOwnerIfAbsent(
    { mode: 'policy', privateKey: key.privateKey, publicJwk: key.publicJwk, did, createdAt: NOW },
    passkey,
  );
  const ledger = new GrantLedger();
  const gate: UnlockGate = {
    mode: async () => 'policy',
    request: async (steps) => (allow ? { ok: true, grant: ledger.mint(steps, NOW) } : { ok: false, reason: 'cancelled' }),
  };
  const calls: string[] = [];
  const bodies: Record<string, string> = {};
  const stub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    bodies[url] = String(init?.body ?? '');
    const route = routes[url];
    return route ? route(init ?? {}) : new Response('{}', { status: 404 });
  }) as typeof fetch;
  const deps: IssuanceDeps = {
    config: { registryOrigin: ISSUER, registryDid: did },
    fetch: stub,
    gate,
    ledger,
    store,
    clock: () => NOW,
  };
  return { deps, calls, bodies };
}

const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status });
const offer = () => {
  const r = parseOffer(
    JSON.stringify({
      credential_issuer: ISSUER,
      credential_configuration_ids: ['PersonCredential'],
      grants: { [PRE_AUTHORIZED_GRANT]: { 'pre-authorized_code': 'code-1' } },
    }),
  );
  if (!r.ok) throw new Error('offer');
  return r.value;
};
const happy = {
  [`${ISSUER}/.well-known/openid-credential-issuer`]: json({
    credential_issuer: ISSUER,
    credential_endpoint: `${ISSUER}/credential`,
    nonce_endpoint: `${ISSUER}/nonce`,
  }),
  [`${ISSUER}/.well-known/oauth-authorization-server`]: json({ issuer: ISSUER, token_endpoint: `${ISSUER}/token` }),
  [`${ISSUER}/token`]: json({ access_token: 'at-1', c_nonce: 'unused' }),
  [`${ISSUER}/nonce`]: json({ c_nonce: 'n-1' }),
  [`${ISSUER}/credential`]: json({ credential: 'cred~' }),
};

describe('issuance flow (smoke)', () => {
  it('reaches the credential and sends a bearer token with a proof JWT', async () => {
    const { deps, calls, bodies } = await setup(true, happy);
    const r = await runIssuance(offer(), deps, { confirmReplace: async () => true });
    // Verification (task 10.3) rejects the placeholder credential; the request itself was made.
    expect(r).toMatchObject({ ok: false, stage: 'verify' });
    expect(calls.filter((c) => c.endsWith('/credential')).at(-1)).toBe(`POST ${ISSUER}/credential`);
    const sent = JSON.parse(bodies[`${ISSUER}/credential`] as string);
    expect(sent.credential_configuration_id).toBe('PersonCredential');
    expect(sent.proof.jwt.split('.')).toHaveLength(3);
    expect(await deps.store.isCodeSpent('code-1')).toBe(true);
  });

  it('makes no credential request when unlock is denied', async () => {
    const { deps, calls } = await setup(false, happy);
    const r = await runIssuance(offer(), deps, { confirmReplace: async () => true });
    expect(r).toMatchObject({ ok: false, stage: 'unlock', code: 'cancelled' });
    expect(calls.some((c) => c.endsWith('/credential'))).toBe(false);
  });

  const nonceOf = (body: string): string =>
    JSON.parse(Buffer.from(JSON.parse(body).proof.jwt.split('.')[1], 'base64url').toString()).nonce;

  it('retries once on invalid_nonce with the c_nonce of the error body and a new proof', async () => {
    const sent: string[] = [];
    const routes = {
      ...happy,
      [`${ISSUER}/credential`]: (init: RequestInit) => {
        sent.push(String(init.body));
        return sent.length === 1
          ? new Response(JSON.stringify({ error: 'invalid_nonce', c_nonce: 'n-2' }), { status: 400 })
          : new Response(JSON.stringify({ credential: 'cred~' }), { status: 200 });
      },
    };
    const { deps, calls } = await setup(true, routes);
    const r = await runIssuance(offer(), deps, { confirmReplace: async () => true });
    expect(r).toMatchObject({ ok: false, stage: 'verify' });
    expect(sent.map(nonceOf)).toEqual(['n-1', 'n-2']);
    expect(calls.filter((c) => c === `POST ${ISSUER}/nonce`)).toHaveLength(1);
  });

  it('fetches a new nonce on use_fresh_nonce and aborts with the second error code', async () => {
    let nonces = 0;
    const sent: string[] = [];
    const routes = {
      ...happy,
      [`${ISSUER}/nonce`]: () => new Response(JSON.stringify({ c_nonce: `n-${++nonces}` }), { status: 200 }),
      [`${ISSUER}/credential`]: (init: RequestInit) => {
        sent.push(String(init.body));
        const error = sent.length === 1 ? 'use_fresh_nonce' : 'invalid_nonce';
        return new Response(JSON.stringify({ error }), { status: 400 });
      },
    };
    const { deps } = await setup(true, routes);
    const r = await runIssuance(offer(), deps, { confirmReplace: async () => true });
    expect(r).toMatchObject({ ok: false, stage: 'credential', code: 'invalid_nonce' });
    expect(sent.map(nonceOf)).toEqual(['n-1', 'n-2']);
  });

  it('rejects a metadata issuer mismatch before any other request', async () => {
    const routes = {
      ...happy,
      [`${ISSUER}/.well-known/openid-credential-issuer`]: json({ credential_issuer: 'https://evil.test' }),
    };
    const { deps, calls } = await setup(true, routes);
    const r = await runIssuance(offer(), deps, { confirmReplace: async () => true });
    expect(r).toMatchObject({ ok: false, stage: 'metadata', code: 'issuer_mismatch' });
    expect(calls).toHaveLength(1);
  });
});
