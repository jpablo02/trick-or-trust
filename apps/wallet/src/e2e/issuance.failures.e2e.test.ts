/**
 * Issuance failure cases against the real Registry (Requirements 17.4, 17.5, 17.6, 17.8).
 */
import { describe, expect, it } from 'vitest';
import { signProofJwt } from '@trick-or-trust/seal';
import { createOwnerSigner } from '../signer.js';
import type { CredentialOffer } from '../flows/offer.js';
import { PRE_AUTHORIZED_GRANT } from '../flows/offer.js';
import { runIssuance } from '../flows/issuance.js';
import type { WalletEnv, RegistryHarness } from './harness.js';
import { createRegistryHarness, createWalletEnv } from './harness.js';

const hooks = { confirmReplace: () => Promise.resolve(true) };

async function tokenFor(h: RegistryHarness, offer: CredentialOffer): Promise<Response> {
  const code = offer.grants[PRE_AUTHORIZED_GRANT]['pre-authorized_code'];
  return h.fetch(`${h.baseUrl}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: PRE_AUTHORIZED_GRANT, 'pre-authorized_code': code }).toString(),
  });
}

async function requestCredential(
  h: RegistryHarness,
  env: WalletEnv,
  accessToken: string,
  nonce: string,
): Promise<Response> {
  const unlocked = await env.gate.request(['proof']);
  if (!unlocked.ok) throw new Error('unlock failed');
  const signer = await createOwnerSigner({
    grant: unlocked.grant,
    step: 'proof',
    ledger: env.ledger,
    store: env.store,
    clock: env.issuanceDeps.clock,
  });
  const proof = await signProofJwt({ signer, audience: h.baseUrl, nonce }, { clock: env.issuanceDeps.clock });
  env.ledger.release(unlocked.grant);
  if (!proof.ok) throw new Error('proof failed');
  return h.fetch(`${h.baseUrl}/credential`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      credential_configuration_id: 'PersonCredential',
      proof: { proof_type: 'jwt', jwt: proof.value.jwt },
    }),
  });
}

describe('issuance failures (e2e)', () => {
  it('rejects a second redemption of the same code and issues no extra credential (17.4)', async () => {
    const h = await createRegistryHarness();
    const env = await createWalletEnv(h, 'prf');
    const offer = await h.mintOffer();

    const first = await runIssuance(offer, env.issuanceDeps, hooks);
    expect(first.ok).toBe(true);
    const stored = await env.store.listPersons();
    expect(stored).toHaveLength(1);

    // The Wallet refuses to redeem a spent code.
    const again = await runIssuance(offer, env.issuanceDeps, hooks);
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.code).toBe('code_spent');

    // The Registry itself refuses it too (a Wallet that does not remember the code).
    const res = await tokenFor(h, offer);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(((await res.json()) as Record<string, unknown>)['access_token']).toBeUndefined();

    const after = await env.store.listPersons();
    expect(after).toHaveLength(1);
    expect(after[0]?.id).toBe(stored[0]?.id);
    h.assertNoExternalCalls();
  });

  it('rejects a reused nonce and stores nothing (17.5)', async () => {
    const h = await createRegistryHarness();
    const env = await createWalletEnv(h, 'policy');
    const t1 = (await (await tokenFor(h, await h.mintOffer())).json()) as { access_token: string };
    const t2 = (await (await tokenFor(h, await h.mintOffer())).json()) as { access_token: string };
    const nonceRes = await h.fetch(`${h.baseUrl}/nonce`, { method: 'POST' });
    const { c_nonce: nonce } = (await nonceRes.json()) as { c_nonce: string };

    const ok = await requestCredential(h, env, t1.access_token, nonce);
    expect(ok.status).toBe(200);
    const reused = await requestCredential(h, env, t2.access_token, nonce);
    expect(reused.status).toBeGreaterThanOrEqual(400);
    const body = (await reused.json()) as Record<string, unknown>;
    expect(body['error']).toBe('invalid_nonce');
    expect(body['credential']).toBeUndefined();

    // Nothing was stored by the Wallet.
    expect(await env.store.listPersons()).toHaveLength(0);
    h.assertNoExternalCalls();
  });

  it('rejects a credential from a Registry whose key differs from the pinned DID (17.6)', async () => {
    const real = await createRegistryHarness();
    const other = await createRegistryHarness();
    expect(other.config.registryDid).not.toBe(real.config.registryDid);
    const env = await createWalletEnv(real, 'prf');
    // The Wallet pins a different Registry DID than the one the Registry actually has.
    const deps = {
      ...env.issuanceDeps,
      config: { ...real.walletConfig, registryDid: other.config.registryDid },
    };
    const offer = await real.mintOffer();
    const result = await runIssuance(offer, deps, hooks);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.stage).toBe('verify');
    expect(await env.store.listPersons()).toHaveLength(0);
    real.assertNoExternalCalls();
  });

  it('builds no proof, sends no credential request and stores nothing when the gate is denied (17.8)', async () => {
    const h = await createRegistryHarness();
    const env = await createWalletEnv(h, 'prf');
    env.double.settings.outcome = 'deny';
    const offer = await h.mintOffer();

    const result = await runIssuance(offer, env.issuanceDeps, hooks);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.stage).toBe('unlock');
    expect(h.calls.some((c) => c === `POST ${h.baseUrl}/credential`)).toBe(false);
    expect(await env.store.listPersons()).toHaveLength(0);
    h.assertNoExternalCalls();
  });
});
