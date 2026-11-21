import { issuePersonCredential, jwkToDid } from '@trick-or-trust/seal';
import type { PrivateJwk, PublicJwk } from '@trick-or-trust/seal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateProtectedKey, ownerDidFromJwk, unwrapOwnerKey } from '../key-protection.js';
import { MemoryKeyStore } from '../store/memory-store.js';
import type { PasskeyRecord } from '../store/types.js';
import type { UnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import { runIssuance } from './issuance.js';
import type { IssuanceDeps, IssuanceResult } from './issuance.js';
import { PRE_AUTHORIZED_GRANT, parseOffer } from './offer.js';

// **Validates: Requirements 6.4, 6.5, 6.6, 6.7, 7.5, 7.9, 7.10, 7.11, 7.12, 8.4, 8.5, 8.6, 8.7**

const NOW = 1_793_448_000_000;
const ISSUER = 'https://registry.test';
type Route = (init: RequestInit) => Response | Promise<Response>;
const json = (body: unknown, status = 200): Route => () => new Response(JSON.stringify(body), { status });

async function keypair() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const priv = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as unknown as PrivateJwk;
  const { kty, crv, x, y } = priv as unknown as Record<string, string>;
  const pub = { kty, crv, x, y } as unknown as PublicJwk;
  const did = jwkToDid(pub);
  if (!did.ok) throw new Error('did');
  return { priv, pub, did: did.value };
}

interface Opts {
  mode?: 'policy' | 'prf';
  allowUnlock?: boolean;
  routes?: Record<string, Route>;
  /** Credential signed by this key instead of the Registry key. */
  forgeWith?: 'other';
  credential?: string;
}

async function setup(opts: Opts = {}) {
  const reg = await keypair();
  const forger = await keypair();
  const store = new MemoryKeyStore();
  const ledger = new GrantLedger();
  const mode = opts.mode ?? 'policy';
  let ownerPub: PublicJwk;
  let unlockKey: CryptoKey | undefined;
  if (mode === 'policy') {
    const key = await generateProtectedKey('policy');
    ownerPub = key.publicJwk;
    const passkey: PasskeyRecord = { credentialId: new Uint8Array([1]), rpId: 'w.test', mode: 'policy', prfSupported: false };
    await store.createOwnerIfAbsent(
      { mode: 'policy', privateKey: key.privateKey, publicJwk: key.publicJwk, did: ownerDidFromJwk(key.publicJwk), createdAt: NOW },
      passkey,
    );
  } else {
    const prf = crypto.getRandomValues(new Uint8Array(32));
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const key = await generateProtectedKey('prf', prf, salt);
    ownerPub = key.publicJwk;
    unlockKey = await unwrapOwnerKey(key, prf, salt);
    const passkey: PasskeyRecord = {
      credentialId: new Uint8Array([1]),
      rpId: 'w.test',
      mode: 'prf',
      prfSupported: true,
      prfSalt: crypto.getRandomValues(new Uint8Array(32)),
      hkdfSalt: salt,
    };
    await store.createOwnerIfAbsent(
      { mode: 'prf', wrapped: key.wrapped, iv: key.iv, publicJwk: key.publicJwk, did: ownerDidFromJwk(key.publicJwk), createdAt: NOW },
      passkey,
    );
  }
  const issued = await issuePersonCredential(
    {
      registryKey: opts.forgeWith === 'other' ? forger.priv : reg.priv,
      ownerDid: ownerDidFromJwk(ownerPub),
      claims: { name: 'Victor Frankenstein' },
      expiresAt: NOW + 86_400_000,
    },
    { clock: () => NOW },
  );
  if (!issued.ok) throw new Error('issue');
  const gate: UnlockGate = {
    mode: async () => mode,
    request: async (steps) =>
      opts.allowUnlock === false
        ? { ok: false, reason: 'cancelled' }
        : { ok: true, grant: ledger.mint(steps, NOW, unlockKey) },
  };
  const routes: Record<string, Route> = {
    [`${ISSUER}/.well-known/openid-credential-issuer`]: json({
      credential_issuer: ISSUER,
      credential_endpoint: `${ISSUER}/credential`,
      nonce_endpoint: `${ISSUER}/nonce`,
    }),
    [`${ISSUER}/.well-known/oauth-authorization-server`]: json({ issuer: ISSUER, token_endpoint: `${ISSUER}/token` }),
    [`${ISSUER}/token`]: json({ access_token: 'at-1' }),
    [`${ISSUER}/nonce`]: json({ c_nonce: 'n-1' }),
    [`${ISSUER}/credential`]: json({ credential: opts.credential ?? issued.value.credential }),
    [`${ISSUER}/registry-key`]: json({ did: reg.did, jwk: reg.pub }),
    ...opts.routes,
  };
  const calls: string[] = [];
  const stub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    const route = routes[url];
    return route ? route(init ?? {}) : new Response('{}', { status: 404 });
  }) as typeof fetch;
  const deps: IssuanceDeps = {
    config: { registryOrigin: ISSUER, registryDid: reg.did },
    fetch: stub,
    gate,
    ledger,
    store,
    clock: () => NOW,
  };
  return { deps, store, calls, reg, credentialId: issued.value.id };
}

let n = 0;
const offer = () => {
  const r = parseOffer(
    JSON.stringify({
      credential_issuer: ISSUER,
      credential_configuration_ids: ['PersonCredential'],
      grants: { [PRE_AUTHORIZED_GRANT]: { 'pre-authorized_code': `unit-code-${++n}` } },
    }),
  );
  if (!r.ok) throw new Error('offer');
  return r.value;
};
const yes = { confirmReplace: async () => true };
const credentialCalls = (calls: string[]) => calls.filter((c) => c === `POST ${ISSUER}/credential`).length;
const nonceOf = (init: RequestInit): string =>
  JSON.parse(Buffer.from(JSON.parse(String(init.body)).proof.jwt.split('.')[1], 'base64url').toString()).nonce;

afterEach(() => {
  vi.useRealTimers();
});

describe('issuance: nominal runs', () => {
  it.each(['policy', 'prf'] as const)('stores the credential in %s mode', async (mode) => {
    const { deps, store, reg, credentialId } = await setup({ mode });
    const r = await runIssuance(offer(), deps, yes);
    expect(r).toEqual({ ok: true, credentialId });
    expect(await store.getPerson(reg.did)).toMatchObject({ id: credentialId, name: 'Victor Frankenstein' });
  });
});

describe('issuance: metadata (6.4 to 6.7)', () => {
  it('rejects an issuer mismatch after a single request', async () => {
    const { deps, calls } = await setup({
      routes: { [`${ISSUER}/.well-known/openid-credential-issuer`]: json({ credential_issuer: 'https://evil.test' }) },
    });
    const r = await runIssuance(offer(), deps, yes);
    expect(r).toMatchObject({ ok: false, stage: 'metadata', code: 'issuer_mismatch' });
    expect(calls).toHaveLength(1);
  });

  it('rejects a credential endpoint outside the allow-list', async () => {
    const { deps, calls } = await setup({
      routes: {
        [`${ISSUER}/.well-known/openid-credential-issuer`]: json({
          credential_issuer: ISSUER,
          credential_endpoint: 'https://evil.test/credential',
          nonce_endpoint: `${ISSUER}/nonce`,
        }),
      },
    });
    const r = await runIssuance(offer(), deps, yes);
    expect(r).toMatchObject({ ok: false, stage: 'metadata', code: 'endpoint_not_allowed' });
    expect(calls.some((c) => c.includes('evil.test'))).toBe(false);
  });

  it('rejects a token endpoint outside the allow-list before the token request', async () => {
    const { deps, calls } = await setup({
      routes: {
        [`${ISSUER}/.well-known/oauth-authorization-server`]: json({ issuer: ISSUER, token_endpoint: 'https://evil.test/token' }),
      },
    });
    const r = await runIssuance(offer(), deps, yes);
    expect(r).toMatchObject({ ok: false, stage: 'metadata', code: 'endpoint_not_allowed' });
    expect(calls.some((c) => c.includes('/token'))).toBe(false);
  });

  it('rejects an offer whose issuer is not allowed', async () => {
    const { deps, calls } = await setup();
    const bad = parseOffer(
      JSON.stringify({
        credential_issuer: 'https://evil.test',
        credential_configuration_ids: ['PersonCredential'],
        grants: { [PRE_AUTHORIZED_GRANT]: { 'pre-authorized_code': 'evil-code' } },
      }),
    );
    if (!bad.ok) throw new Error('offer');
    const r = await runIssuance(bad.value, deps, yes);
    expect(r).toMatchObject({ ok: false, stage: 'offer', code: 'issuer_not_allowed' });
    expect(calls).toHaveLength(0);
  });

  it('times out after 10 s and succeeds on retry of the same offer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let hits = 0;
    let seen!: () => void;
    const started = new Promise<void>((res) => (seen = res));
    const metaUrl = `${ISSUER}/.well-known/openid-credential-issuer`;
    const ok = json({ credential_issuer: ISSUER, credential_endpoint: `${ISSUER}/credential`, nonce_endpoint: `${ISSUER}/nonce` });
    const { deps, store } = await setup({
      routes: {
        [metaUrl]: (init) => {
          if (++hits === 1) {
            seen();
            return new Promise<Response>(() => undefined);
          }
          return ok(init);
        },
      },
    });
    const o = offer();
    const first = runIssuance(o, deps, yes);
    await started;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await first).toMatchObject({ ok: false, stage: 'metadata', code: 'timeout', retryable: true });
    expect(await store.isCodeSpent(`unit-code-${n}`)).toBe(false);
    vi.useRealTimers();
    expect(await runIssuance(o, deps, yes)).toMatchObject({ ok: true });
  });

  it('reports invalid JSON as retryable and succeeds on retry', async () => {
    let hits = 0;
    const metaUrl = `${ISSUER}/.well-known/openid-credential-issuer`;
    const ok = json({ credential_issuer: ISSUER, credential_endpoint: `${ISSUER}/credential`, nonce_endpoint: `${ISSUER}/nonce` });
    const { deps } = await setup({
      routes: { [metaUrl]: (init) => (++hits === 1 ? new Response('<html>', { status: 200 }) : ok(init)) },
    });
    const o = offer();
    expect(await runIssuance(o, deps, yes)).toMatchObject({ ok: false, stage: 'metadata', code: 'invalid_json', retryable: true });
    expect(await runIssuance(o, deps, yes)).toMatchObject({ ok: true });
  });
});

describe('issuance: token and credential errors (7.5, 7.9, 7.10)', () => {
  it('surfaces the token error code and goes no further', async () => {
    const { deps, calls, store } = await setup({ routes: { [`${ISSUER}/token`]: json({ error: 'invalid_grant' }, 400) } });
    const r = await runIssuance(offer(), deps, yes);
    expect(r).toMatchObject({ ok: false, stage: 'token', code: 'invalid_grant' });
    expect(calls.some((c) => c.endsWith('/nonce') || c.endsWith('/credential'))).toBe(false);
    expect(await store.isCodeSpent(`unit-code-${n}`)).toBe(true);
  });

  it('refuses a spent code without any token request', async () => {
    const { deps, calls } = await setup();
    const o = offer();
    await deps.store.markCodeSpent(`unit-code-${n}`, NOW);
    const r = await runIssuance(o, deps, yes);
    expect(r).toMatchObject({ ok: false, stage: 'token', code: 'code_spent' });
    expect(calls.some((c) => c.endsWith('/token'))).toBe(false);
  });

  it('surfaces a credential error code without retrying or storing', async () => {
    const { deps, calls, store } = await setup({ routes: { [`${ISSUER}/credential`]: json({ error: 'invalid_proof' }, 400) } });
    const r = await runIssuance(offer(), deps, yes);
    expect(r).toMatchObject({ ok: false, stage: 'credential', code: 'invalid_proof' });
    expect(credentialCalls(calls)).toBe(1);
    expect(await store.listPersons()).toHaveLength(0);
  });

  it('falls back to the HTTP status when the error body has no code', async () => {
    const { deps } = await setup({ routes: { [`${ISSUER}/credential`]: () => new Response('boom', { status: 503 }) } });
    expect(await runIssuance(offer(), deps, yes)).toMatchObject({ ok: false, stage: 'credential', code: 'http_503' });
  });
});

describe('issuance: unlock and nonce retry (7.11, 7.12)', () => {
  it('makes no credential request when the unlock is denied', async () => {
    const { deps, calls } = await setup({ allowUnlock: false });
    const r = await runIssuance(offer(), deps, yes);
    expect(r).toMatchObject({ ok: false, stage: 'unlock', code: 'cancelled' });
    expect(credentialCalls(calls)).toBe(0);
  });

  it('retries once on invalid_nonce with a new nonce, then succeeds', async () => {
    const sent: string[] = [];
    const { deps, store, reg } = await setup({
      routes: {
        [`${ISSUER}/credential`]: async (init) => {
          sent.push(nonceOf(init));
          if (sent.length === 1) return new Response(JSON.stringify({ error: 'invalid_nonce', c_nonce: 'n-2' }), { status: 400 });
          return new Response(JSON.stringify({ credential: 'placeholder' }), { status: 200 });
        },
      },
    });
    const r = await runIssuance(offer(), deps, yes);
    expect(sent).toEqual(['n-1', 'n-2']);
    // The placeholder is not a valid credential, so verification rejects it and nothing is stored.
    expect(r).toMatchObject({ ok: false, stage: 'verify' });
    expect(await store.getPerson(reg.did)).toBeUndefined();
  });

  it('aborts when the second attempt also fails with a nonce error', async () => {
    const sent: string[] = [];
    const { deps } = await setup({
      routes: {
        [`${ISSUER}/credential`]: (init) => {
          sent.push(nonceOf(init));
          return new Response(JSON.stringify({ error: 'invalid_nonce', c_nonce: `n-${sent.length + 1}` }), { status: 400 });
        },
      },
    });
    const r = await runIssuance(offer(), deps, yes);
    expect(r).toMatchObject({ ok: false, stage: 'credential', code: 'invalid_nonce' });
    expect(sent).toEqual(['n-1', 'n-2']);
  });
});

describe('issuance: verification (8.4 to 8.7)', () => {
  it('discards a credential signed by another key', async () => {
    const { deps, store } = await setup({ forgeWith: 'other' });
    const r: IssuanceResult = await runIssuance(offer(), deps, yes);
    expect(r).toMatchObject({ ok: false, stage: 'verify' });
    expect(await store.listPersons()).toHaveLength(0);
  });

  it('fails closed when the key document names another identifier', async () => {
    const other = await keypair();
    const { deps, store } = await setup({
      routes: { [`${ISSUER}/registry-key`]: json({ did: other.did, jwk: other.pub }) },
    });
    const r = await runIssuance(offer(), deps, yes);
    expect(r).toMatchObject({ ok: false, stage: 'verify', code: 'identifier_mismatch', retryable: true });
    expect(await store.listPersons()).toHaveLength(0);
  });

  it('fails closed when the key document JWK does not derive the pinned identifier', async () => {
    const other = await keypair();
    const { deps, reg } = await setup();
    const fetchOrig = deps.fetch;
    deps.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('/registry-key')
        ? new Response(JSON.stringify({ did: reg.did, jwk: other.pub }), { status: 200 })
        : fetchOrig(input, init)) as typeof fetch;
    expect(await runIssuance(offer(), deps, yes)).toMatchObject({ ok: false, stage: 'verify', code: 'identifier_mismatch' });
  });

  const seedOld = async (s: Awaited<ReturnType<typeof setup>>) => {
    const old = { id: 'old', issuer: s.reg.did, name: 'Old', expiresAt: NOW + 1, token: 'old~' };
    await s.store.replacePerson(s.reg.did, old);
    return old;
  };

  it('replaces the existing credential when confirmed', async () => {
    const s = await setup();
    await seedOld(s);
    const r = await runIssuance(offer(), s.deps, yes);
    expect(r).toEqual({ ok: true, credentialId: s.credentialId });
    expect((await s.store.listPersons()).map((p) => p.id)).toEqual([s.credentialId]);
  });

  it('keeps the existing credential when declined', async () => {
    const s = await setup();
    const old = await seedOld(s);
    const r = await runIssuance(offer(), s.deps, { confirmReplace: async () => false });
    expect(r).toMatchObject({ ok: false, stage: 'store', code: 'replace_declined' });
    expect(await s.store.listPersons()).toEqual([old]);
  });

  it('keeps the existing credential when no answer arrives within 60 s', async () => {
    const s = await setup();
    const old = await seedOld(s);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let asked!: () => void;
    const wasAsked = new Promise<void>((res) => (asked = res));
    const run = runIssuance(offer(), s.deps, {
      confirmReplace: () => {
        asked();
        return new Promise<boolean>(() => undefined);
      },
    });
    await wasAsked;
    await vi.advanceTimersByTimeAsync(59_999);
    let settled = false;
    void run.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await run).toMatchObject({ ok: false, stage: 'store', code: 'replace_declined' });
    expect(await s.store.listPersons()).toEqual([old]);
  });
});
