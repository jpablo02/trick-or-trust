import { describe, expect, it } from 'vitest';
import {
  isGithubClientId,
  isGithubClientSecret,
  isHttpUrl,
  isLocalHttpOrigin,
  isTelegramChatId,
  isTelegramToken,
  parseOrigin,
  parseOriginList,
  parseP256PrivateJwk,
} from './formats.js';
import { parseDotenv } from './env-parse.js';
import { DEFAULTS } from './defaults.js';
import { fakeGithubSecret, fakePrivateJwk, fakePrivateJwkText, fakeTelegramToken } from './testing/secrets.js';
import { readExample } from './testing/examples.js';

describe('P-256 private JWK', () => {
  it('accepts a real key and exposes the public part and the secrets', () => {
    const jwk = fakePrivateJwk(1);
    const r = parseP256PrivateJwk(fakePrivateJwkText(1));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.publicPart).toEqual({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y });
      expect(r.secrets).toContain(jwk.d);
      expect(JSON.stringify(r.publicPart)).not.toContain(jwk.d as string);
    }
  });

  it('rejects text that is not JSON, not an object, or an array', () => {
    expect(parseP256PrivateJwk('').ok).toBe(false);
    expect(parseP256PrivateJwk('{oops').ok).toBe(false);
    expect(parseP256PrivateJwk('"text"').ok).toBe(false);
    expect(parseP256PrivateJwk('null').ok).toBe(false);
    expect(parseP256PrivateJwk('[]').ok).toBe(false);
  });

  it('rejects a wrong type, curve, missing member or bad length', () => {
    const base = { ...fakePrivateJwk(2) } as Record<string, unknown>;
    const bad = (patch: Record<string, unknown>): boolean =>
      parseP256PrivateJwk(JSON.stringify({ ...base, ...patch })).ok;
    expect(bad({})).toBe(true);
    expect(bad({ kty: 'RSA' })).toBe(false);
    expect(bad({ crv: 'P-384' })).toBe(false);
    expect(bad({ d: undefined })).toBe(false);
    expect(bad({ x: undefined })).toBe(false);
    expect(bad({ y: 5 })).toBe(false);
    expect(bad({ x: (base.x as string).slice(1) })).toBe(false);
    expect(bad({ d: (base.d as string) + 'A' })).toBe(false);
    expect(bad({ y: '!'.repeat(43) })).toBe(false);
  });

  it('rejects a public-only JWK', () => {
    const { d: _d, ...pub } = fakePrivateJwk(3);
    expect(parseP256PrivateJwk(JSON.stringify(pub)).ok).toBe(false);
  });
});

describe('Telegram settings', () => {
  it('accepts a token-shaped value', () => {
    expect(isTelegramToken(fakeTelegramToken(1))).toBe(true);
    expect(isTelegramToken(fakeTelegramToken(99))).toBe(true);
  });

  it('rejects wrong shapes', () => {
    const t = fakeTelegramToken(4);
    expect(isTelegramToken('')).toBe(false);
    expect(isTelegramToken(t.replace(':', ''))).toBe(false);
    expect(isTelegramToken(t.slice(0, -1))).toBe(false);
    expect(isTelegramToken(t + 'x')).toBe(false);
    expect(isTelegramToken(` ${t}`)).toBe(false);
    expect(isTelegramToken('abc' + t)).toBe(false);
  });

  it('accepts positive and negative chat ids', () => {
    expect(isTelegramChatId('123456789')).toBe(true);
    expect(isTelegramChatId('-1001234567890')).toBe(true);
    expect(isTelegramChatId('0')).toBe(true);
  });

  it('rejects empty, non-numeric, signed-plus and over-long chat ids', () => {
    for (const v of ['', '-', '12a', '+5', '1.5', ' 7', '1'.repeat(21)]) {
      expect(isTelegramChatId(v)).toBe(false);
    }
  });
});

describe('GitHub settings', () => {
  it('accepts both client id shapes', () => {
    expect(isGithubClientId('Iv1.' + '0123456789abcdef')).toBe(true);
    expect(isGithubClientId('A1b2C3d4E5f6G7h8I9j0')).toBe(true);
  });

  it('rejects wrong client ids', () => {
    for (const v of ['', 'Iv1.xyz', 'Iv1.' + '0123456789abcde', 'Iv1.' + '0123456789ABCDEF', 'short', 'a'.repeat(21), 'a-'.repeat(10)]) {
      expect(isGithubClientId(v)).toBe(false);
    }
  });

  it('accepts exactly 40 lowercase hex characters', () => {
    expect(isGithubClientSecret(fakeGithubSecret(1))).toBe(true);
  });

  it('rejects other lengths, uppercase and non-hex', () => {
    const s = fakeGithubSecret(2);
    expect(isGithubClientSecret('')).toBe(false);
    expect(isGithubClientSecret(s.slice(1))).toBe(false);
    expect(isGithubClientSecret(s + '0')).toBe(false);
    expect(isGithubClientSecret(s.toUpperCase().replace(/[0-9]/g, 'A'))).toBe(false);
    expect(isGithubClientSecret('g'.repeat(40))).toBe(false);
  });
});

describe('origins and URLs', () => {
  it('accepts bare origins', () => {
    for (const v of ['http://localhost:5173', 'https://example.com', 'http://127.0.0.1:8788']) {
      expect(parseOrigin(v)).toBe(true);
    }
  });

  it('rejects trailing slash, path, credentials, other schemes and junk', () => {
    for (const v of [
      '',
      'localhost:5173',
      'http://localhost:5173/',
      'http://localhost:5173/app',
      'http://user:pw@localhost:5173',
      'ftp://example.com',
      'javascript:alert(1)',
      '*',
      'not a url',
    ]) {
      expect(parseOrigin(v)).toBe(false);
    }
  });

  it('checks every entry of an origin list', () => {
    expect(parseOriginList('http://localhost:5173')).toBe(true);
    expect(parseOriginList('http://localhost:5173, https://example.com')).toBe(true);
    expect(parseOriginList('')).toBe(false);
    expect(parseOriginList('http://localhost:5173,')).toBe(false);
    expect(parseOriginList('http://localhost:5173,http://a.test/')).toBe(false);
  });

  it('isHttpUrl accepts http and https URLs only', () => {
    expect(isHttpUrl('http://localhost:8787')).toBe(true);
    expect(isHttpUrl('https://example.com/path?q=1')).toBe(true);
    expect(isHttpUrl('ftp://example.com')).toBe(false);
    expect(isHttpUrl('')).toBe(false);
    expect(isHttpUrl('localhost')).toBe(false);
  });

  it('isLocalHttpOrigin recognizes localhost and 127.0.0.1 over http', () => {
    expect(isLocalHttpOrigin('http://localhost:8788')).toBe(true);
    expect(isLocalHttpOrigin('http://127.0.0.1:8788')).toBe(true);
    expect(isLocalHttpOrigin('https://localhost:8788')).toBe(false);
    expect(isLocalHttpOrigin('https://relay.example.com')).toBe(false);
  });
});

describe('example files on disk', () => {
  it('registry .env.example: placeholders are empty, defaults are valid', () => {
    const env = parseDotenv(readExample('apps/registry/.env.example'));
    expect(env.REGISTRY_KEY).toBe('');
    expect(parseP256PrivateJwk(env.REGISTRY_KEY ?? '').ok).toBe(false);
    expect(isGithubClientId(env.GITHUB_CLIENT_ID ?? '')).toBe(false);
    expect(isGithubClientSecret(env.GITHUB_CLIENT_SECRET ?? '')).toBe(false);
    expect(env.PUBLIC_BASE_URL).toBe(DEFAULTS.registryOrigin);
    expect(parseOrigin(env.PUBLIC_BASE_URL ?? '')).toBe(true);
    expect(env.PORT).toBe('8787');
    expect(parseOriginList(env.REGISTRY_ALLOWED_ORIGINS ?? '')).toBe(true);
    expect(env.REGISTRY_ALLOWED_ORIGINS).toBe(DEFAULTS.walletOrigin);
  });

  it('wallet .env.example: origins are valid, DID is a placeholder', () => {
    const env = parseDotenv(readExample('apps/wallet/.env.example'));
    expect(env.VITE_REGISTRY_ORIGIN).toBe(DEFAULTS.registryOrigin);
    expect(parseOrigin(env.VITE_REGISTRY_ORIGIN ?? '')).toBe(true);
    expect(env.VITE_REGISTRY_DID).toBe('');
    expect(env.VITE_DEMO_HOSTS).toBe(DEFAULTS.relayOrigin);
    expect(parseOriginList(env.VITE_DEMO_HOSTS ?? '')).toBe(true);
  });

  it('relay .env.example: allowed origins contain the Wallet origin', () => {
    const env = parseDotenv(readExample('apps/relay/.env.example'));
    expect(env.PORT).toBe('8788');
    expect(parseOriginList(env.RELAY_ALLOWED_ORIGINS ?? '')).toBe(true);
    expect((env.RELAY_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim())).toContain(DEFAULTS.walletOrigin);
  });

  it('guard.env.example: local origins are valid, secrets are placeholders', () => {
    const env = parseDotenv(readExample('packages/guard/guard.env.example'));
    expect(env.TTT_RELAY_ORIGIN).toBe(DEFAULTS.relayOrigin);
    expect(parseOrigin(env.TTT_RELAY_ORIGIN ?? '')).toBe(true);
    expect(isLocalHttpOrigin(env.TTT_RELAY_ORIGIN ?? '')).toBe(true);
    expect(isHttpUrl(env.TTT_WALLET_URL ?? '')).toBe(true);
    expect(env.TTT_GUARD_DEV).toBe('1');
    expect(isTelegramToken(env.TTT_TELEGRAM_BOT_TOKEN ?? '')).toBe(false);
    expect(isTelegramChatId(env.TTT_TELEGRAM_CHAT_ID ?? '')).toBe(false);
    expect(env.TTT_WORKSPACE_ROOT).toBeTruthy();
    // Optional settings stay commented out.
    expect(env).not.toHaveProperty('TTT_AGENT_STORE');
    expect(env).not.toHaveProperty('TTT_GUARD_RETRY_COOLDOWN');
  });
});
