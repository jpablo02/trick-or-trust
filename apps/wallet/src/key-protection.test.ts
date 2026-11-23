import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const webauthn = vi.hoisted(() => ({
  supported: true,
  platform: true as boolean | 'throw',
}));

vi.mock('@simplewebauthn/browser', () => ({
  browserSupportsWebAuthn: () => webauthn.supported,
  platformAuthenticatorIsAvailable: async () => {
    if (webauthn.platform === 'throw') throw new Error('boom');
    return webauthn.platform;
  },
}));

import {
  checkPlatform,
  generateProtectedKey,
  ownerDidFromJwk,
  unwrapOwnerKey,
} from './key-protection';

const prf = (): Uint8Array => crypto.getRandomValues(new Uint8Array(32));

describe('checkPlatform: missing capabilities (Requirement 1.9)', () => {
  beforeEach(() => {
    webauthn.supported = true;
    webauthn.platform = true;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('passes when every capability is present', async () => {
    expect(await checkPlatform()).toEqual({ ok: true });
  });

  /** Makes the first subtle call with the given algorithm name reject. */
  const breakSubtle = (method: 'generateKey' | 'importKey', algo: string): void => {
    const original = crypto.subtle[method].bind(crypto.subtle) as (...a: unknown[]) => Promise<unknown>;
    vi.spyOn(crypto.subtle, method).mockImplementation(((...args: unknown[]) => {
      const name = (args[method === 'generateKey' ? 0 : 2] as { name?: string } | string) ?? '';
      const n = typeof name === 'string' ? name : name.name;
      return n === algo ? Promise.reject(new Error('unsupported')) : original(...args);
    }) as never);
  };

  const cases: Array<{ name: string; reason: string; word: RegExp; setup: () => void }> = [
    { name: 'ES256', reason: 'es256', word: /ES256/, setup: () => breakSubtle('generateKey', 'ECDSA') },
    { name: 'AES-GCM', reason: 'aes-gcm', word: /AES-GCM/, setup: () => breakSubtle('generateKey', 'AES-GCM') },
    { name: 'HKDF', reason: 'hkdf', word: /HKDF/, setup: () => breakSubtle('importKey', 'HKDF') },
    {
      name: 'IndexedDB',
      reason: 'indexeddb',
      word: /IndexedDB/,
      setup: () => vi.stubGlobal('indexedDB', undefined),
    },
    {
      name: 'WebAuthn (unsupported browser)',
      reason: 'webauthn',
      word: /WebAuthn/,
      setup: () => {
        webauthn.supported = false;
      },
    },
    {
      name: 'WebAuthn (no platform authenticator)',
      reason: 'webauthn',
      word: /WebAuthn/,
      setup: () => {
        webauthn.platform = false;
      },
    },
    {
      name: 'WebAuthn (availability check throws)',
      reason: 'webauthn',
      word: /WebAuthn/,
      setup: () => {
        webauthn.platform = 'throw';
      },
    },
  ];

  for (const c of cases) {
    it(`names ${c.name} and creates nothing`, async () => {
      const open = indexedDB ? vi.spyOn(indexedDB, 'open') : undefined;
      const exportKey = vi.spyOn(crypto.subtle, 'exportKey');
      const wrapKey = vi.spyOn(crypto.subtle, 'wrapKey');
      c.setup();

      const r = await checkPlatform();

      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.reason).toBe(c.reason);
      expect(r.message).toMatch(c.word);
      expect(Object.keys(r).sort()).toEqual(['message', 'ok', 'reason']);
      expect(open).not.toHaveBeenCalled();
      expect(exportKey).not.toHaveBeenCalled();
      expect(wrapKey).not.toHaveBeenCalled();
    });
  }
});

describe('checkPlatform: exact messages (Requirements 13.1, 13.2, 13.3)', () => {
  const OLD_WEBAUTHN =
    'This browser has no WebAuthn passkey support with a built-in (platform) authenticator.';

  beforeEach(() => {
    webauthn.supported = true;
    webauthn.platform = true;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('webauthn message is the old sentence followed by the browser hint', async () => {
    webauthn.platform = false;
    const r = await checkPlatform();
    expect(r).toEqual({
      ok: false,
      reason: 'webauthn',
      message: `${OLD_WEBAUTHN} Try Microsoft Edge or Google Chrome.`,
    });
  });

  it('webauthn is still reported for no WebAuthn support, no platform authenticator and a throw', async () => {
    for (const setup of [
      () => {
        webauthn.supported = false;
      },
      () => {
        webauthn.platform = false;
      },
      () => {
        webauthn.platform = 'throw';
      },
    ]) {
      webauthn.supported = true;
      webauthn.platform = true;
      setup();
      const r = await checkPlatform();
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.reason).toBe('webauthn');
        expect(r.message).toBe(`${OLD_WEBAUTHN} Try Microsoft Edge or Google Chrome.`);
      }
    }
  });

  it('the other four messages are unchanged', async () => {
    const fail = (method: 'generateKey' | 'importKey', algo: string): void => {
      const original = crypto.subtle[method].bind(crypto.subtle) as (...a: unknown[]) => Promise<unknown>;
      vi.spyOn(crypto.subtle, method).mockImplementation(((...args: unknown[]) => {
        const a = args[method === 'generateKey' ? 0 : 2] as { name?: string } | string;
        const n = typeof a === 'string' ? a : a?.name;
        return n === algo ? Promise.reject(new Error('unsupported')) : original(...args);
      }) as never);
    };

    fail('generateKey', 'ECDSA');
    expect(await checkPlatform()).toEqual({
      ok: false,
      reason: 'es256',
      message: 'This browser cannot do ES256 (ECDSA P-256) signatures.',
    });
    vi.restoreAllMocks();

    fail('generateKey', 'AES-GCM');
    expect(await checkPlatform()).toEqual({
      ok: false,
      reason: 'aes-gcm',
      message: 'This browser cannot do AES-GCM encryption.',
    });
    vi.restoreAllMocks();

    fail('importKey', 'HKDF');
    expect(await checkPlatform()).toEqual({
      ok: false,
      reason: 'hkdf',
      message: 'This browser cannot do HKDF key derivation.',
    });
    vi.restoreAllMocks();

    vi.stubGlobal('indexedDB', undefined);
    expect(await checkPlatform()).toEqual({
      ok: false,
      reason: 'indexeddb',
      message: 'This browser has no IndexedDB storage.',
    });
  });
});

describe('PRF_Mode record (Requirements 1.5, 1.7)', () => {
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const output = prf();

  it('stores only wrapped bytes, an IV and the public JWK: no CryptoKey', async () => {
    const rec = await generateProtectedKey('prf', output, salt);

    expect(Object.keys(rec).sort()).toEqual(['iv', 'mode', 'publicJwk', 'wrapped']);
    expect(rec.wrapped).toBeInstanceOf(Uint8Array);
    expect(rec.iv).toHaveLength(12);
    expect(Object.keys(rec.publicJwk).sort()).toEqual(['crv', 'kty', 'x', 'y']);
    for (const value of Object.values(rec)) expect(value).not.toBeInstanceOf(CryptoKey);
    expect('privateKey' in rec).toBe(false);
    expect('d' in rec.publicJwk).toBe(false);
  });

  it('unwraps with the right PRF output into a non-extractable sign-only key, and rejects exportKey on it', async () => {
    const rec = await generateProtectedKey('prf', output, salt);
    const unlocked = await unwrapOwnerKey(rec, output, salt);

    expect(unlocked.extractable).toBe(false);
    expect(unlocked.usages).toEqual(['sign']);
    await expect(crypto.subtle.exportKey('pkcs8', unlocked)).rejects.toThrow();
    await expect(crypto.subtle.exportKey('jwk', unlocked)).rejects.toThrow();
  });

  it('rejects unwrapping with a different PRF output', async () => {
    const rec = await generateProtectedKey('prf', output, salt);
    await expect(unwrapOwnerKey(rec, prf(), salt)).rejects.toThrow();
  });

  it('derives a did:jwk identifier from the public JWK', async () => {
    const rec = await generateProtectedKey('prf', output, salt);
    expect(ownerDidFromJwk(rec.publicJwk).startsWith('did:jwk:')).toBe(true);
  });
});

describe('Policy_Mode record (Requirements 1.5, 1.7)', () => {
  it('holds a non-extractable sign-only CryptoKey and rejects exportKey on it', async () => {
    const rec = await generateProtectedKey('policy');

    expect(Object.keys(rec).sort()).toEqual(['mode', 'privateKey', 'publicJwk']);
    expect(rec.privateKey).toBeInstanceOf(CryptoKey);
    expect(rec.privateKey.extractable).toBe(false);
    expect(rec.privateKey.usages).toEqual(['sign']);
    await expect(crypto.subtle.exportKey('pkcs8', rec.privateKey)).rejects.toThrow();
    await expect(crypto.subtle.exportKey('jwk', rec.privateKey)).rejects.toThrow();
  });

  it('derives a did:jwk identifier from the public JWK', async () => {
    const rec = await generateProtectedKey('policy');
    expect(ownerDidFromJwk(rec.publicJwk).startsWith('did:jwk:')).toBe(true);
  });
});
