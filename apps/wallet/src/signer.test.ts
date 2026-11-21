import { describe, expect, it } from 'vitest';
import { base64url } from 'jose';
import { createOwnerSigner, SignerError, type SignerErrorCode } from './signer';
import { GrantLedger, GRANT_TTL_MS, type Grant, type GrantPurpose } from './unlock/grant-ledger';
import { generateTestKey, type TestKey } from './testing/keys';

const NOW = 1000;
const decode = (s: string): Uint8Array<ArrayBuffer> => new Uint8Array(base64url.decode(s));

function policyStore(k: TestKey) {
  return {
    getOwner: async () => ({
      mode: 'policy' as const,
      privateKey: k.privateKey,
      publicJwk: k.publicJwk,
      did: k.did as never,
      createdAt: 0,
    }),
  };
}

function prfStore(k: TestKey) {
  return {
    getOwner: async () => ({
      mode: 'prf' as const,
      wrapped: new Uint8Array(1),
      iv: new Uint8Array(12),
      publicJwk: k.publicJwk,
      did: k.did as never,
      createdAt: 0,
    }),
  };
}

const emptyStore = { getOwner: async () => undefined };

async function codeOf(p: Promise<unknown>): Promise<SignerErrorCode | 'resolved'> {
  try {
    await p;
    return 'resolved';
  } catch (e) {
    if (!(e instanceof SignerError)) throw e;
    return e.code;
  }
}

function make(
  k: TestKey,
  ledger: GrantLedger,
  grant: Grant | undefined,
  step: GrantPurpose,
  extra: { subtle?: Pick<SubtleCrypto, 'sign'>; clock?: () => number } = {},
) {
  return createOwnerSigner({
    grant,
    step,
    ledger,
    store: policyStore(k),
    clock: extra.clock ?? (() => NOW),
    ...(extra.subtle ? { subtle: extra.subtle } : {}),
  });
}

describe('createOwnerSigner', () => {
  it('signs with a signature that verifies under the stored public JWK, as unpadded base64url of 64 bytes', async () => {
    const k = await generateTestKey();
    const ledger = new GrantLedger();
    const grant = ledger.mint(['binding'], NOW);
    const signer = await make(k, ledger, grant, 'binding');
    expect(signer.publicJwk).toEqual(k.publicJwk);
    const sig = await signer.sign('header.payload');
    expect(sig).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(sig).not.toContain('=');
    const bytes = decode(sig);
    expect(bytes.length).toBe(64);
    const ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      k.publicKey,
      bytes,
      new TextEncoder().encode('header.payload'),
    );
    expect(ok).toBe(true);
  });

  it('rejects with no_grant when there is no grant', async () => {
    const k = await generateTestKey();
    const signer = await make(k, new GrantLedger(), undefined, 'binding');
    expect(await codeOf(signer.sign('a.b'))).toBe('no_grant');
  });

  it('rejects with no_grant for a grant the ledger did not issue', async () => {
    const k = await generateTestKey();
    const foreign = new GrantLedger().mint(['binding'], NOW);
    const signer = await make(k, new GrantLedger(), foreign, 'binding');
    expect(await codeOf(signer.sign('a.b'))).toBe('no_grant');
  });

  it('rejects with grant_consumed on a repeated call', async () => {
    const k = await generateTestKey();
    const ledger = new GrantLedger();
    const signer = await make(k, ledger, ledger.mint(['proof'], NOW), 'proof');
    await signer.sign('a.b');
    expect(await codeOf(signer.sign('a.b'))).toBe('grant_consumed');
  });

  it('rejects with grant_expired for a grant 60 s old', async () => {
    const k = await generateTestKey();
    const ledger = new GrantLedger();
    const signer = await make(k, ledger, ledger.mint(['proof'], NOW), 'proof', {
      clock: () => NOW + GRANT_TTL_MS,
    });
    expect(await codeOf(signer.sign('a.b'))).toBe('grant_expired');
  });

  it('rejects with wrong_step and retires the grant', async () => {
    const k = await generateTestKey();
    const ledger = new GrantLedger();
    const grant = ledger.mint(['challenge', 'mandate'], NOW);
    const wrong = await make(k, ledger, grant, 'mandate');
    expect(await codeOf(wrong.sign('a.b'))).toBe('wrong_step');
    const right = await make(k, ledger, grant, 'challenge');
    expect(await codeOf(right.sign('a.b'))).toBe('grant_consumed');
  });

  it('rejects with key_missing and releases the grant when no Owner key is stored', async () => {
    const ledger = new GrantLedger();
    const grant = ledger.mint(['proof'], NOW);
    const k = await generateTestKey();
    await expect(
      createOwnerSigner({ grant, step: 'proof', ledger, store: emptyStore, clock: () => NOW }),
    ).rejects.toMatchObject({ code: 'key_missing' });
    expect(ledger.take(grant, 'proof', NOW)).toEqual({ ok: false, reason: 'consumed' });
    void k;
  });

  it('rejects with key_missing in PRF_Mode when the grant holds no Unlocked_Key', async () => {
    const k = await generateTestKey();
    const ledger = new GrantLedger();
    const grant = ledger.mint(['proof'], NOW);
    const signer = await createOwnerSigner({
      grant,
      step: 'proof',
      ledger,
      store: prfStore(k),
      clock: () => NOW,
    });
    expect(await codeOf(signer.sign('a.b'))).toBe('key_missing');
  });

  it('signs with the Unlocked_Key from the grant in PRF_Mode', async () => {
    const k = await generateTestKey();
    const ledger = new GrantLedger();
    const grant = ledger.mint(['proof'], NOW, k.privateKey);
    const signer = await createOwnerSigner({
      grant,
      step: 'proof',
      ledger,
      store: prfStore(k),
      clock: () => NOW,
    });
    const bytes = decode(await signer.sign('a.b'));
    expect(
      await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, k.publicKey, bytes, new TextEncoder().encode('a.b')),
    ).toBe(true);
  });

  it('a two-step grant signs the challenge then the mandate with the same key, then drops it', async () => {
    const k = await generateTestKey();
    const ledger = new GrantLedger();
    const grant = ledger.mint(['challenge', 'mandate'], NOW, k.privateKey);
    const used: CryptoKey[] = [];
    const subtle = {
      sign: (alg: AlgorithmIdentifier | EcdsaParams, key: CryptoKey, data: BufferSource) => {
        used.push(key);
        return crypto.subtle.sign(alg, key, data);
      },
    };
    const store = prfStore(k);
    const first = await createOwnerSigner({ grant, step: 'challenge', ledger, store, clock: () => NOW, subtle });
    const second = await createOwnerSigner({ grant, step: 'mandate', ledger, store, clock: () => NOW, subtle });
    const s1 = await first.sign('c.c');
    // the grant is still alive after the first step
    const s2 = await second.sign('m.m');
    expect(used).toEqual([k.privateKey, k.privateKey]);
    for (const [sig, data] of [
      [s1, 'c.c'],
      [s2, 'm.m'],
    ] as const) {
      expect(
        await crypto.subtle.verify(
          { name: 'ECDSA', hash: 'SHA-256' },
          k.publicKey,
          decode(sig),
          new TextEncoder().encode(data),
        ),
      ).toBe(true);
    }
    expect(ledger.take(grant, 'mandate', NOW)).toEqual({ ok: false, reason: 'consumed' });
    expect(await codeOf(second.sign('m.m'))).toBe('grant_consumed');
  });

  it('drops the key after a failure in the first step of a two-step grant', async () => {
    const k = await generateTestKey();
    const ledger = new GrantLedger();
    const grant = ledger.mint(['challenge', 'mandate'], NOW, k.privateKey);
    const subtle = { sign: async () => { throw new Error('boom'); } };
    const store = prfStore(k);
    const first = await createOwnerSigner({ grant, step: 'challenge', ledger, store, clock: () => NOW, subtle });
    const second = await createOwnerSigner({ grant, step: 'mandate', ledger, store, clock: () => NOW });
    expect(await codeOf(first.sign('a.b'))).toBe('sign_failed');
    expect(await codeOf(second.sign('a.b'))).toBe('grant_consumed');
  });

  it('wraps a throwing subtle.sign as sign_failed with the cause, and drops the key', async () => {
    const k = await generateTestKey();
    const ledger = new GrantLedger();
    const grant = ledger.mint(['binding'], NOW, k.privateKey);
    const cause = new Error('hardware fault');
    const subtle = { sign: async () => { throw cause; } };
    const signer = await createOwnerSigner({
      grant, step: 'binding', ledger, store: prfStore(k), clock: () => NOW, subtle,
    });
    const err = await signer.sign('a.b').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SignerError);
    expect((err as SignerError).code).toBe('sign_failed');
    expect((err as SignerError).cause).toBe(cause);
    expect(ledger.take(grant, 'binding', NOW)).toEqual({ ok: false, reason: 'consumed' });
  });

  it.each([0, 63, 65, 71])('rejects a %i-byte signature as sign_failed and drops the key', async (len) => {
    const k = await generateTestKey();
    const ledger = new GrantLedger();
    const grant = ledger.mint(['binding'], NOW, k.privateKey);
    const subtle = { sign: async () => new Uint8Array(len).buffer };
    const signer = await createOwnerSigner({
      grant, step: 'binding', ledger, store: prfStore(k), clock: () => NOW, subtle,
    });
    expect(await codeOf(signer.sign('a.b'))).toBe('sign_failed');
    expect(ledger.take(grant, 'binding', NOW)).toEqual({ ok: false, reason: 'consumed' });
  });

  it('a subtle.sign that never settles leaves sign pending, returns no signature and the grant stays spent', async () => {
    const k = await generateTestKey();
    const ledger = new GrantLedger();
    const grant = ledger.mint(['binding'], NOW, k.privateKey);
    const subtle = { sign: () => new Promise<ArrayBuffer>(() => {}) };
    const signer = await createOwnerSigner({
      grant, step: 'binding', ledger, store: prfStore(k), clock: () => NOW, subtle,
    });
    const outcome = await Promise.race([
      signer.sign('a.b').then(() => 'settled', () => 'settled'),
      new Promise<string>((r) => setTimeout(() => r('pending'), 20)),
    ]);
    expect(outcome).toBe('pending');
    expect(ledger.take(grant, 'binding', NOW)).toEqual({ ok: false, reason: 'consumed' });
    const again = await createOwnerSigner({
      grant, step: 'binding', ledger, store: prfStore(k), clock: () => NOW,
    });
    expect(await codeOf(again.sign('a.b'))).toBe('grant_consumed');
  });

  it('drops the key after success', async () => {
    const k = await generateTestKey();
    const ledger = new GrantLedger();
    const grant = ledger.mint(['revoke'], NOW, k.privateKey);
    const signer = await createOwnerSigner({
      grant, step: 'revoke', ledger, store: prfStore(k), clock: () => NOW,
    });
    await signer.sign('a.b');
    expect(ledger.take(grant, 'revoke', NOW)).toEqual({ ok: false, reason: 'consumed' });
  });
});
