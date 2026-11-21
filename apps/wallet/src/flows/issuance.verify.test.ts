import { issuePersonCredential, jwkToDid } from '@trick-or-trust/seal';
import type { PrivateJwk, PublicJwk } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { generateProtectedKey, ownerDidFromJwk } from '../key-protection.js';
import { MemoryKeyStore } from '../store/memory-store.js';
import type { PasskeyRecord } from '../store/types.js';
import type { UnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import { runIssuance } from './issuance.js';
import type { IssuanceDeps } from './issuance.js';
import { PRE_AUTHORIZED_GRANT, parseOffer } from './offer.js';

// Verification and storage of the Person_Credential. **Validates: Requirements 7.8, 8.1 to 8.8**

const NOW = 1_793_448_000_000;
const ISSUER = 'https://registry.test';
const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status });

async function registryKey() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const priv = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as unknown as PrivateJwk;
  const { kty, crv, x, y } = priv as unknown as Record<string, string>;
  const pub = { kty, crv, x, y } as unknown as PublicJwk;
  const did = jwkToDid(pub);
  if (!did.ok) throw new Error('did');
  return { priv, pub, did: did.value };
}

async function setup(opts: { credentialFor?: 'owner' | 'other'; keyDid?: 'registry' | 'other' }) {
  const reg = await registryKey();
  const other = await registryKey();
  const store = new MemoryKeyStore();
  const key = await generateProtectedKey('policy');
  const did = ownerDidFromJwk(key.publicJwk);
  const passkey: PasskeyRecord = { credentialId: new Uint8Array([1]), rpId: 'w.test', mode: 'policy', prfSupported: false };
  await store.createOwnerIfAbsent(
    { mode: 'policy', privateKey: key.privateKey, publicJwk: key.publicJwk, did, createdAt: NOW },
    passkey,
  );
  const holder = opts.credentialFor === 'other' ? (await generateProtectedKey('policy')).publicJwk : key.publicJwk;
  const issued = await issuePersonCredential(
    {
      registryKey: reg.priv,
      ownerDid: ownerDidFromJwk(holder),
      claims: { name: 'Victor Frankenstein' },
      expiresAt: NOW + 86_400_000,
    },
    { clock: () => NOW },
  );
  if (!issued.ok) throw new Error('issue');
  const ledger = new GrantLedger();
  const gate: UnlockGate = {
    mode: async () => 'policy',
    request: async (steps) => ({ ok: true, grant: ledger.mint(steps, NOW) }),
  };
  const shown = opts.keyDid === 'other' ? other : reg;
  const routes: Record<string, () => Response> = {
    [`${ISSUER}/.well-known/openid-credential-issuer`]: json({
      credential_issuer: ISSUER,
      credential_endpoint: `${ISSUER}/credential`,
      nonce_endpoint: `${ISSUER}/nonce`,
    }),
    [`${ISSUER}/.well-known/oauth-authorization-server`]: json({ issuer: ISSUER, token_endpoint: `${ISSUER}/token` }),
    [`${ISSUER}/token`]: json({ access_token: 'at-1' }),
    [`${ISSUER}/nonce`]: json({ c_nonce: 'n-1' }),
    [`${ISSUER}/credential`]: json({ credential: issued.value.credential }),
    [`${ISSUER}/registry-key`]: json({ did: shown.did, jwk: shown.pub }),
  };
  const stub = (async (input: RequestInfo | URL) => {
    const route = routes[String(input)];
    return route ? route() : new Response('{}', { status: 404 });
  }) as typeof fetch;
  const deps: IssuanceDeps = {
    config: { registryOrigin: ISSUER, registryDid: reg.did },
    fetch: stub,
    gate,
    ledger,
    store,
    clock: () => NOW,
  };
  return { deps, store, credentialId: issued.value.id, token: issued.value.credential, reg };
}

let n = 0;
const offer = () => {
  const r = parseOffer(
    JSON.stringify({
      credential_issuer: ISSUER,
      credential_configuration_ids: ['PersonCredential'],
      grants: { [PRE_AUTHORIZED_GRANT]: { 'pre-authorized_code': `code-${++n}` } },
    }),
  );
  if (!r.ok) throw new Error('offer');
  return r.value;
};

describe('verify and store the Person_Credential', () => {
  it('stores a valid credential and returns its real id', async () => {
    const { deps, store, credentialId, reg } = await setup({});
    const r = await runIssuance(offer(), deps, { confirmReplace: async () => true });
    expect(r).toEqual({ ok: true, credentialId });
    const stored = await store.getPerson(reg.did);
    expect(stored).toMatchObject({ id: credentialId, name: 'Victor Frankenstein', expiresAt: NOW + 86_400_000 });
  });

  it('discards a credential bound to another holder', async () => {
    const { deps, store } = await setup({ credentialFor: 'other' });
    const r = await runIssuance(offer(), deps, { confirmReplace: async () => true });
    expect(r).toMatchObject({ ok: false, stage: 'verify', code: 'wrong_holder' });
    expect(await store.listPersons()).toHaveLength(0);
  });

  it('fails closed with a retry option when the key document names another identifier', async () => {
    const { deps, store } = await setup({ keyDid: 'other' });
    const r = await runIssuance(offer(), deps, { confirmReplace: async () => true });
    expect(r).toMatchObject({ ok: false, stage: 'verify', code: 'identifier_mismatch', retryable: true });
    expect(await store.listPersons()).toHaveLength(0);
  });

  it('keeps the existing credential when the Owner declines the replacement', async () => {
    const { deps, store, reg } = await setup({});
    const old = { id: 'old', issuer: reg.did, name: 'Old', expiresAt: NOW + 1, token: 'old~' };
    await store.replacePerson(reg.did, old);
    const r = await runIssuance(offer(), deps, { confirmReplace: async () => false });
    expect(r).toMatchObject({ ok: false, stage: 'store', code: 'replace_declined' });
    expect(await store.listPersons()).toEqual([old]);
  });

  it('replaces the existing credential when the Owner confirms', async () => {
    const { deps, store, reg, credentialId } = await setup({});
    await store.replacePerson(reg.did, { id: 'old', issuer: reg.did, name: 'Old', expiresAt: NOW + 1, token: 'old~' });
    const r = await runIssuance(offer(), deps, { confirmReplace: async () => true });
    expect(r).toEqual({ ok: true, credentialId });
    expect((await store.listPersons()).map((p) => p.id)).toEqual([credentialId]);
  });
});
