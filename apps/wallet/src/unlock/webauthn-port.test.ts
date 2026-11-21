import { describe, expect, it } from 'vitest';
import { createWebAuthnDouble, deterministicPrf } from '../testing/webauthn-double';
import { createBrowserWebAuthn } from './webauthn-browser';
import { WebAuthnError } from './webauthn-port';

const challenge = new Uint8Array(32).fill(9);
const salt = new Uint8Array(32).fill(3);

describe('WebAuthn test double', () => {
  it('returns a deterministic PRF output only when a salt is given', async () => {
    const d = createWebAuthnDouble({ prfOutput: deterministicPrf('a') });
    const a = await d.get({ challenge, credentialId: d.settings.credentialId, prfSalt: salt });
    const b = await d.get({ challenge, credentialId: d.settings.credentialId, prfSalt: salt });
    expect(a.prfOutput).toEqual(b.prfOutput);
    expect((await d.get({ challenge, credentialId: d.settings.credentialId })).prfOutput).toBeUndefined();
  });

  it('returns no PRF output when PRF is not available', async () => {
    const d = createWebAuthnDouble();
    expect((await d.get({ challenge, credentialId: d.settings.credentialId, prfSalt: salt })).prfOutput).toBeUndefined();
    expect((await d.create({ challenge, rpId: 'x', userId: new Uint8Array(1) })).prfEnabled).toBe(false);
  });

  it.each([
    ['deny', 'denied'],
    ['cancel', 'cancelled'],
    ['timeout', 'timeout'],
  ] as const)('%s rejects with %s', async (outcome, code) => {
    const d = createWebAuthnDouble({ outcome });
    await expect(d.get({ challenge, credentialId: d.settings.credentialId })).rejects.toMatchObject({ code });
  });

  it('sets the user-verified flag unless mutated', async () => {
    const ok = createWebAuthnDouble();
    expect(((await ok.get({ challenge, credentialId: ok.settings.credentialId })).authenticatorData[32]! & 4)).toBe(4);
    const bad = createWebAuthnDouble({ mutate: { userVerified: true } });
    expect(((await bad.get({ challenge, credentialId: bad.settings.credentialId })).authenticatorData[32]! & 4)).toBe(0);
  });

  it('mutates the credential id', async () => {
    const d = createWebAuthnDouble({ mutate: { credentialId: true } });
    const r = await d.get({ challenge, credentialId: d.settings.credentialId });
    expect(r.credentialId).not.toEqual(d.settings.credentialId);
  });
});

describe('browser adapter', () => {
  it('requests platform, required UV and PRF, and returns the PRF bytes', async () => {
    let seen: CredentialRequestOptions | undefined;
    const prf = new Uint8Array([1, 2, 3]).buffer;
    const fake = {
      create: async () => null,
      get: async (o?: CredentialRequestOptions) => {
        seen = o;
        return {
          rawId: new Uint8Array([7]).buffer,
          response: { clientDataJSON: new Uint8Array([1]).buffer, authenticatorData: new Uint8Array([2]).buffer },
          getClientExtensionResults: () => ({ prf: { results: { first: prf } } }),
        } as unknown as Credential;
      },
    };
    const port = createBrowserWebAuthn({ rpName: 'W', credentials: fake });
    const r = await port.get({ challenge, credentialId: new Uint8Array([7]), prfSalt: salt });
    expect(r.prfOutput).toEqual(new Uint8Array([1, 2, 3]));
    expect(seen?.publicKey?.userVerification).toBe('required');
    expect((seen?.publicKey?.extensions as { prf: { eval: { first: unknown } } }).prf.eval.first).toBeDefined();
  });

  it('create asks for a platform authenticator with user verification', async () => {
    let seen: CredentialCreationOptions | undefined;
    const fake = {
      get: async () => null,
      create: async (o?: CredentialCreationOptions) => {
        seen = o;
        return {
          rawId: new Uint8Array([7]).buffer,
          getClientExtensionResults: () => ({ prf: { enabled: true } }),
        } as unknown as Credential;
      },
    };
    const port = createBrowserWebAuthn({ rpName: 'W', credentials: fake });
    const r = await port.create({ challenge, rpId: 'wallet.test', userId: new Uint8Array([1]) });
    expect(r.prfEnabled).toBe(true);
    expect(seen?.publicKey?.authenticatorSelection).toMatchObject({
      authenticatorAttachment: 'platform',
      userVerification: 'required',
    });
  });

  it('maps NotAllowedError to cancelled and null to cancelled', async () => {
    const notAllowed = Object.assign(new Error('x'), { name: 'NotAllowedError' });
    const p1 = createBrowserWebAuthn({
      rpName: 'W',
      credentials: { create: async () => null, get: async () => Promise.reject(notAllowed) },
    });
    await expect(p1.get({ challenge, credentialId: new Uint8Array([1]) })).rejects.toBeInstanceOf(WebAuthnError);
    await expect(p1.get({ challenge, credentialId: new Uint8Array([1]) })).rejects.toMatchObject({ code: 'cancelled' });
    await expect(p1.create({ challenge, rpId: 'a', userId: new Uint8Array([1]) })).rejects.toMatchObject({
      code: 'cancelled',
    });
  });
});
