import { jwkToDid, verifyBinding } from '@trick-or-trust/seal';
import type { PublicJwk } from '@trick-or-trust/seal';
import { describe, expect, it } from 'vitest';
import { generateProtectedKey, ownerDidFromJwk } from '../key-protection.js';
import { MemoryKeyStore } from '../store/memory-store.js';
import type { PasskeyRecord } from '../store/types.js';
import type { UnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import { issueOwnerBinding, prepareBinding } from './binding.js';

const NOW = 1_700_000_000_000;

async function agentDid() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const jwk = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as JsonWebKey;
  const r = jwkToDid({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as PublicJwk);
  if (!r.ok) throw new Error('did');
  return r.value;
}

async function setup(allow: boolean) {
  const store = new MemoryKeyStore();
  const key = await generateProtectedKey('policy');
  const did = ownerDidFromJwk(key.publicJwk);
  const passkey: PasskeyRecord = {
    credentialId: new Uint8Array([1]),
    rpId: 'wallet.test',
    mode: 'policy',
    prfSupported: false,
  };
  await store.createOwnerIfAbsent(
    { mode: 'policy', privateKey: key.privateKey, publicJwk: key.publicJwk, did, createdAt: NOW },
    passkey,
  );
  const ledger = new GrantLedger();
  const gate: UnlockGate = {
    mode: async () => 'policy',
    request: async (steps) =>
      allow ? { ok: true, grant: ledger.mint(steps, NOW) } : { ok: false, reason: 'cancelled' },
  };
  return { deps: { gate, ledger, store, clock: () => NOW }, did, store };
}

describe('binding flow', () => {
  it('prepareBinding validates, rejects own DID, names owner or "unknown"', async () => {
    const { did } = await setup(true);
    const agent = await agentDid();
    expect(prepareBinding(agent, did, undefined)).toEqual({
      ok: true,
      value: { agentDid: agent, ownerName: 'unknown' },
    });
    expect(prepareBinding(agent, did, { name: 'Ada' })).toMatchObject({ ok: true, value: { ownerName: 'Ada' } });
    expect(prepareBinding(did, did, undefined)).toEqual({ ok: false, error: 'own_key' });
    expect(prepareBinding('nope', did, undefined)).toEqual({ ok: false, error: 'invalid_agent' });
  });

  it('issues and stores a verifiable binding', async () => {
    const { deps, store } = await setup(true);
    const agent = await agentDid();
    const r = await issueOwnerBinding({ agentDid: agent, validityDays: 7 }, deps);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.expiresAt).toBe(NOW + 7 * 86_400_000);
    expect(await store.listBindings()).toEqual([r.value]);
    expect((await verifyBinding({ credential: r.value.credential, revocations: { ids: [] } }, { clock: () => NOW })).ok).toBe(
      true,
    );
  });

  it('rejects malformed and non-P-256 DIDs', async () => {
    const { did } = await setup(true);
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const ed = `did:jwk:${b64({ kty: 'OKP', crv: 'Ed25519', x: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' })}`;
    const k1 = `did:jwk:${b64({ kty: 'EC', crv: 'secp256k1', x: 'AA', y: 'AA' })}`;
    const priv = `did:jwk:${b64({ kty: 'EC', crv: 'P-256', x: 'AA', y: 'AA', d: 'AA' })}`;
    for (const bad of ['', 'did:jwk:', 'did:jwk:!!!', 'did:web:example.com', 'x'.repeat(3000), ed, k1, priv]) {
      expect(prepareBinding(bad, did, undefined)).toEqual({ ok: false, error: 'invalid_agent' });
    }
    expect(prepareBinding(undefined as unknown as string, did, undefined)).toEqual({
      ok: false,
      error: 'invalid_agent',
    });
  });

  it('accepts 90 days and rejects other values before any grant request', async () => {
    const { deps } = await setup(true);
    const ok = await issueOwnerBinding({ agentDid: await agentDid(), validityDays: 90 }, deps);
    expect(ok.ok && ok.value.expiresAt).toBe(NOW + 90 * 86_400_000);
    let requests = 0;
    const gate: UnlockGate = {
      mode: async () => 'policy',
      request: async (steps) => {
        requests += 1;
        return { ok: true, grant: deps.ledger.mint(steps, NOW) };
      },
    };
    const bad = await issueOwnerBinding(
      { agentDid: await agentDid(), validityDays: 91 as unknown as 90 },
      { ...deps, gate },
    );
    expect(bad).toEqual({ ok: false, error: { code: 'invalid_validity' } });
    expect(requests).toBe(0);
  });

  it('uses a supplied grant without requesting or releasing it', async () => {
    const { deps } = await setup(false);
    const grant = deps.ledger.mint(['binding', 'mandate'], NOW);
    const r = await issueOwnerBinding({ agentDid: await agentDid(), validityDays: 90 }, deps, grant);
    expect(r.ok).toBe(true);
    // The binding step was taken; the mandate step is still available, so the grant was not released.
    expect(deps.ledger.take(grant, 'mandate', NOW)).toMatchObject({ ok: true });
  });

  it('rejects the owner own key when issuing and stores nothing', async () => {
    const { deps, did, store } = await setup(true);
    expect(await issueOwnerBinding({ agentDid: did, validityDays: 7 }, deps)).toEqual({
      ok: false,
      error: { code: 'own_key' },
    });
    expect(await store.listBindings()).toEqual([]);
  });

  it('names the owner "unknown" without a Person_Credential and uses the name when present', async () => {
    const { did } = await setup(true);
    const agent = await agentDid();
    const none = prepareBinding(agent, did, undefined);
    expect(none.ok && none.value.ownerName).toBe('unknown');
    const some = prepareBinding(agent, did, { name: 'Grace' });
    expect(some.ok && some.value.ownerName).toBe('Grace');
  });

  it('issues nothing when the Passkey check fails', async () => {
    const { deps, store } = await setup(true);
    const failing: UnlockGate = {
      mode: async () => 'policy',
      request: async () => ({ ok: false, reason: 'verification_failed' }),
    };
    const r = await issueOwnerBinding({ agentDid: await agentDid(), validityDays: 1 }, { ...deps, gate: failing });
    expect(r).toEqual({ ok: false, error: { code: 'not_confirmed', reason: 'verification_failed' } });
    expect(await store.listBindings()).toEqual([]);
  });

  it('does not report success when the store write fails', async () => {
    const { deps, store } = await setup(true);
    store.putBinding = async () => {
      throw new Error('disk full');
    };
    const r = await issueOwnerBinding({ agentDid: await agentDid(), validityDays: 30 }, deps);
    expect(r).toEqual({ ok: false, error: { code: 'not_saved' } });
    expect(await store.listBindings()).toEqual([]);
  });

  it('stores nothing when the gate denies', async () => {
    const { deps, store } = await setup(false);
    const r = await issueOwnerBinding({ agentDid: await agentDid(), validityDays: 30 }, deps);
    expect(r).toEqual({ ok: false, error: { code: 'not_confirmed', reason: 'cancelled' } });
    expect(await store.listBindings()).toEqual([]);
  });
});
