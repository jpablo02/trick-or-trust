import { describe, expect, it, vi } from 'vitest';
import { MemoryKeyStore } from '../store/memory-store.js';
import { createUnlockGate } from '../unlock/gate.js';
import { GrantLedger } from '../unlock/grant-ledger.js';
import { createWebAuthnDouble, deterministicPrf } from '../testing/webauthn-double.js';
import { approveChallenge, denyChallenge, expireChallenge, receiveChallenge } from './challenge.js';
import type { SigningDeps } from './deps.js';
import { runSetup } from './setup.js';

const NOW = 1_000_000;
const raw = { nonce: 'n-1', audience: 'clinic', purpose: 'book', expiresAt: NOW + 60_000 };

async function setup() {
  const store = new MemoryKeyStore();
  const port = createWebAuthnDouble({ prfOutput: deterministicPrf('a') });
  const time = { now: NOW };
  const clock = () => time.now;
  await runSetup({
    port,
    store,
    clock,
    origin: 'https://wallet.test',
    rpId: 'wallet.test',
    checkPlatform: async () => ({ ok: true as const }),
  });
  const ledger = new GrantLedger();
  const gate = createUnlockGate({ port, store, ledger, clock, origin: 'https://wallet.test' });
  const deps: SigningDeps = { gate, ledger, store, clock };
  return { deps, store, port, time };
}

async function receive(deps: SigningDeps, input: unknown = raw) {
  const r = await receiveChallenge(input, deps);
  if (!r.ok) throw new Error('unexpected: ' + r.error.code);
  return r.value;
}

describe('challenge flow', () => {
  it('receives, approves and records the outcome', async () => {
    const { deps, store } = await setup();
    const c = await receive(deps);
    expect((await store.getChallenge('n-1'))?.state).toBe('pending');
    const a = await approveChallenge(c, deps);
    expect(a.ok && a.value.response.jws.split('.').length).toBe(3);
    expect((await store.getChallenge('n-1'))?.state).toBe('approved');
    expect(await store.listActivity()).toEqual([
      { at: NOW, kind: 'approved', audience: 'clinic', purpose: 'book' },
    ]);
    // A decided nonce is rejected, and never reaches the gate.
    const spy = vi.spyOn(deps.gate, 'request');
    const again = await approveChallenge(c, deps);
    expect(!again.ok && again.error.code).toBe('already_decided');
    expect(spy).not.toHaveBeenCalled();
    expect((await store.listActivity()).length).toBe(1);
  });

  it('deny records the denial and its activity entry, and blocks a later approve', async () => {
    const { deps, store } = await setup();
    const c = await receive(deps);
    await denyChallenge(c, deps);
    expect((await store.getChallenge('n-1'))?.state).toBe('denied');
    expect(await store.listActivity()).toEqual([
      { at: NOW, kind: 'denied', audience: 'clinic', purpose: 'book' },
    ]);
    const a = await approveChallenge(c, deps);
    expect(!a.ok && a.error.code).toBe('already_decided');
  });

  it('deny records first, then asks the gate once, signs and returns a decline', async () => {
    const { deps, store } = await setup();
    const c = await receive(deps);
    let stateAtGate: string | undefined;
    const original = deps.gate.request.bind(deps.gate);
    const gate = vi.spyOn(deps.gate, 'request');
    gate.mockImplementation(async (steps) => {
      stateAtGate = (await store.getChallenge('n-1'))?.state;
      return original(steps);
    });
    const r = await denyChallenge(c, deps);
    expect(r.recorded).toBe('recorded');
    expect(r.decline?.jws.split('.').length).toBe(3);
    expect(gate).toHaveBeenCalledTimes(1);
    expect(stateAtGate).toBe('denied');
    expect((await store.getChallenge('n-1'))?.state).toBe('denied');
  });

  it('deny returns no decline but keeps the denial when the unlock is cancelled', async () => {
    const { deps, store, port } = await setup();
    const c = await receive(deps);
    port.settings.outcome = 'cancel';
    const r = await denyChallenge(c, deps);
    expect(r).toEqual({ recorded: 'recorded' });
    expect((await store.getChallenge('n-1'))?.state).toBe('denied');
    expect((await store.listActivity()).map((a) => a.kind)).toEqual(['denied']);
  });

  it('deny returns no decline and does not call the gate when the challenge is expired', async () => {
    const { deps, store, time } = await setup();
    const c = await receive(deps);
    time.now = c.expiresAt;
    const gate = vi.spyOn(deps.gate, 'request');
    const r = await denyChallenge(c, deps);
    expect(r).toEqual({ recorded: 'recorded' });
    expect(gate).not.toHaveBeenCalled();
    expect((await store.getChallenge('n-1'))?.state).toBe('denied');
  });

  it('deny on an already decided challenge reports not_pending, with no decline and no gate call', async () => {
    const { deps } = await setup();
    const c = await receive(deps);
    await approveChallenge(c, deps);
    const gate = vi.spyOn(deps.gate, 'request');
    const r = await denyChallenge(c, deps);
    expect(r).toEqual({ recorded: 'not_pending' });
    expect(gate).not.toHaveBeenCalled();
  });

  it('deny returns no decline when signing throws, and the denial stays', async () => {
    const { deps, store } = await setup();
    const c = await receive(deps);
    vi.spyOn(store, 'getOwner').mockRejectedValue(new Error('disk'));
    const r = await denyChallenge(c, deps);
    expect(r).toEqual({ recorded: 'recorded' });
    expect((await store.getChallenge('n-1'))?.state).toBe('denied');
  });

  it('marks a pending challenge expired when approved after expiry, without calling the gate', async () => {
    const { deps, store, time } = await setup();
    const c = await receive(deps);
    time.now = c.expiresAt;
    const spy = vi.spyOn(deps.gate, 'request');
    const a = await approveChallenge(c, deps);
    expect(!a.ok && a.error.code).toBe('expired');
    expect(spy).not.toHaveBeenCalled();
    expect((await store.getChallenge('n-1'))?.state).toBe('expired');
    expect(await store.listActivity()).toEqual([
      { at: c.expiresAt, kind: 'expired', audience: 'clinic', purpose: 'book' },
    ]);
  });

  it('expireChallenge marks a pending challenge expired', async () => {
    const { deps, store } = await setup();
    const c = await receive(deps);
    await expireChallenge(c, deps);
    expect((await store.getChallenge('n-1'))?.state).toBe('expired');
  });

  it('keeps the challenge pending when the Passkey prompt is cancelled, and can be retried', async () => {
    const { deps, store, port } = await setup();
    const c = await receive(deps);
    port.settings.outcome = 'cancel';
    const a = await approveChallenge(c, deps);
    expect(!a.ok && a.error.code).toBe('unlock_denied');
    expect((await store.getChallenge('n-1'))?.state).toBe('pending');
    expect(await store.listActivity()).toEqual([]);
    port.settings.outcome = 'ok';
    expect((await approveChallenge(c, deps)).ok).toBe(true);
  });

  it('rejects malformed and expired challenges', async () => {
    const { deps, store } = await setup();
    for (const bad of [
      { nonce: 1 },
      null,
      [],
      'x',
      { ...raw, nonce: '' },
      { ...raw, expiresAt: 1.5 },
      { ...raw, expiresAt: '5' },
    ]) {
      const r = await receiveChallenge(bad, deps);
      expect(!r.ok && r.error.code).toBe('invalid_shape');
    }
    const old = await receiveChallenge({ ...raw, nonce: 'n-2', expiresAt: NOW }, deps);
    expect(!old.ok && old.error.code).toBe('expired');
    expect(await store.getChallenge('n-2')).toBeUndefined();
  });

  it('withholds the response when the outcome write fails', async () => {
    const { deps, store } = await setup();
    const c = await receive(deps);
    const spy = vi.spyOn(store, 'recordChallengeOutcome').mockRejectedValueOnce(new Error('disk'));
    const a = await approveChallenge(c, deps);
    expect(a).toEqual({ ok: false, error: { code: 'store_failed' } });
    spy.mockRestore();
    expect((await store.getChallenge('n-1'))?.state).toBe('pending');
    expect(await store.listActivity()).toEqual([]);
  });

  it('reports store_failed when the store cannot be read on receive', async () => {
    const { deps, store } = await setup();
    vi.spyOn(store, 'getChallenge').mockRejectedValueOnce(new Error('disk'));
    const r = await receiveChallenge(raw, deps);
    expect(!r.ok && r.error.code).toBe('store_failed');
  });
});
