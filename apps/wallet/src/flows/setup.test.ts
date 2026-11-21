import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryKeyStore } from '../store/memory-store.js';
import type { OwnerKeyRecord, PasskeyRecord } from '../store/types.js';
import { createWebAuthnDouble, deterministicPrf } from '../testing/webauthn-double.js';
import { runSetup } from './setup.js';

const base = {
  origin: 'https://wallet.test',
  rpId: 'wallet.test',
  clock: () => 1_000,
  checkPlatform: async () => ({ ok: true as const }),
};

afterEach(() => vi.restoreAllMocks());

describe('runSetup', () => {
  it('PRF setup: PRF_Mode, DID, and mode plus salts recorded', async () => {
    const store = new MemoryKeyStore();
    const port = createWebAuthnDouble({ prfOutput: deterministicPrf('a') });
    const r = await runSetup({ ...base, port, store });
    expect(r.ok && r.created && r.owner.mode === 'prf' && r.owner.did.startsWith('did:jwk:')).toBe(true);
    const passkey = await store.getPasskey();
    expect(passkey?.mode).toBe('prf');
    expect(passkey?.prfSupported).toBe(true);
    expect(passkey?.prfSalt?.length).toBe(32);
    expect(passkey?.mode === 'prf' && passkey.hkdfSalt?.length).toBe(32);
    // The recorded salt is the one used for the PRF evaluation.
    expect(Array.from(passkey!.prfSalt!)).toEqual(Array.from(port.getCalls[0]!.prfSalt!));
    expect(await store.getOwner()).toMatchObject({ mode: 'prf' });
  });

  it('Policy setup: Policy_Mode with a non-extractable key and the PRF salt recorded', async () => {
    const store = new MemoryKeyStore();
    const port = createWebAuthnDouble();
    const r = await runSetup({ ...base, port, store });
    expect(r.ok && r.created && r.owner.mode === 'policy').toBe(true);
    const owner = await store.getOwner();
    expect(owner?.mode === 'policy' && owner.privateKey.extractable).toBe(false);
    const passkey = await store.getPasskey();
    expect(passkey?.mode).toBe('policy');
    expect(passkey?.prfSupported).toBe(false);
    expect(passkey?.prfSalt?.length).toBe(32);
  });

  it('Passkey cancel creates no key and allows retry', async () => {
    const store = new MemoryKeyStore();
    const port = createWebAuthnDouble({ outcome: 'cancel' });
    const r = await runSetup({ ...base, port, store });
    expect(!r.ok && r.error.code).toBe('passkey_not_registered');
    expect(await store.getOwner()).toBeUndefined();
    expect(await store.getPasskey()).toBeUndefined();
    port.settings.outcome = 'ok';
    expect((await runSetup({ ...base, port, store })).ok).toBe(true);
  });

  it('key generation failure leaves nothing behind and allows retry', async () => {
    const store = new MemoryKeyStore();
    const port = createWebAuthnDouble();
    vi.spyOn(crypto.subtle, 'generateKey').mockRejectedValueOnce(new Error('boom'));
    const r = await runSetup({ ...base, port, store });
    expect(!r.ok && r.error.code).toBe('setup_failed');
    expect(await store.getOwner()).toBeUndefined();
    expect(await store.getPasskey()).toBeUndefined();
    expect((await runSetup({ ...base, port, store })).ok).toBe(true);
  });

  it('store failure leaves nothing behind and allows retry', async () => {
    const inner = new MemoryKeyStore();
    let failNext = true;
    const store = {
      getOwner: () => inner.getOwner(),
      createOwnerIfAbsent: async (o: OwnerKeyRecord, p: PasskeyRecord) => {
        if (failNext) {
          failNext = false;
          throw new Error('disk full');
        }
        return inner.createOwnerIfAbsent(o, p);
      },
    };
    const port = createWebAuthnDouble({ prfOutput: deterministicPrf('b') });
    const r = await runSetup({ ...base, port, store });
    expect(!r.ok && r.error.code).toBe('setup_failed');
    expect(await inner.getOwner()).toBeUndefined();
    expect(await inner.getPasskey()).toBeUndefined();
    expect((await runSetup({ ...base, port, store })).ok).toBe(true);
    expect(await inner.getOwner()).toBeDefined();
  });

  it('second setup keeps the first key and shows its DID', async () => {
    const store = new MemoryKeyStore();
    const port = createWebAuthnDouble();
    const first = await runSetup({ ...base, port, store });
    const passkeyBefore = await store.getPasskey();
    const prompts = port.createCalls.length;
    const second = await runSetup({ ...base, port, store });
    expect(first.ok && second.ok && !second.created && second.owner.did === first.owner.did).toBe(true);
    expect(second.ok && second.owner).toBe(first.ok && first.owner);
    expect(await store.getPasskey()).toBe(passkeyBefore);
    expect(port.createCalls.length).toBe(prompts);
  });
});
