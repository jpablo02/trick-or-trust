import { describe, expect, it } from 'vitest';
import { parseDotenv } from './env-parse.js';
import { readExample } from './testing/examples.js';
import { fakeTelegramToken } from './testing/secrets.js';

describe('parseDotenv', () => {
  it('reads plain pairs and splits on the first equals sign', () => {
    expect(parseDotenv('A=1\nB=x=y')).toEqual({ A: '1', B: 'x=y' });
  });

  it('skips blanks, comments and lines without a valid key', () => {
    expect(parseDotenv('\n# c\n  # c2\n=novalue\nnoequals\n1BAD=x\nOK=1')).toEqual({ OK: '1' });
  });

  it('accepts the export prefix', () => {
    expect(parseDotenv('export A=1\nexport   B=2')).toEqual({ A: '1', B: '2' });
  });

  it('removes one pair of matching quotes only', () => {
    expect(parseDotenv(`A="x y"\nB='z'\nC="mixed'\nD='"nested"'\nE=""`)).toEqual({
      A: 'x y',
      B: 'z',
      C: `"mixed'`,
      D: '"nested"',
      E: '',
    });
  });

  it('keeps a JSON value in single quotes intact', () => {
    expect(parseDotenv(`K='{"a":"b"}'`)).toEqual({ K: '{"a":"b"}' });
  });

  it('handles CRLF and surrounding spaces', () => {
    expect(parseDotenv('A = 1 \r\nB=2\r\n')).toEqual({ A: '1', B: '2' });
  });

  it('keeps the last value of a repeated key', () => {
    expect(parseDotenv('A=1\nA=2')).toEqual({ A: '2' });
  });

  it('never throws and never returns the raw line for bad input', () => {
    const token = fakeTelegramToken(7);
    const out = parseDotenv(`${token}\n=${token}\n`);
    expect(out).toEqual({});
    expect(() => parseDotenv(undefined as unknown as string)).not.toThrow();
  });

  it('returns empty for empty text', () => {
    expect(parseDotenv('')).toEqual({});
  });
});

describe('parseDotenv on the example files', () => {
  const cases: Array<[string, string[]]> = [
    ['apps/registry/.env.example', ['REGISTRY_KEY', 'GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'PUBLIC_BASE_URL', 'PORT', 'REGISTRY_ALLOWED_ORIGINS', 'REGISTRY_DATA_DIR']],
    ['apps/wallet/.env.example', ['VITE_REGISTRY_ORIGIN', 'VITE_REGISTRY_DID', 'VITE_DEMO_HOSTS']],
    ['apps/relay/.env.example', ['PORT', 'RELAY_ALLOWED_ORIGINS']],
    ['packages/guard/guard.env.example', ['TTT_RELAY_ORIGIN', 'TTT_WALLET_URL', 'TTT_GUARD_DEV', 'TTT_TELEGRAM_BOT_TOKEN', 'TTT_TELEGRAM_CHAT_ID', 'TTT_WORKSPACE_ROOT']],
  ];

  for (const [file, keys] of cases) {
    it(`${file} has exactly the active keys`, () => {
      expect(Object.keys(parseDotenv(readExample(file))).sort()).toEqual([...keys].sort());
    });
  }

  it('commented optional settings are not read', () => {
    const relay = parseDotenv(readExample('apps/relay/.env.example'));
    expect(relay).not.toHaveProperty('RELAY_RATE_LIMIT_PER_MINUTE');
    const registry = parseDotenv(readExample('apps/registry/.env.example'));
    expect(registry).not.toHaveProperty('NONCE_RATE_LIMIT');
  });
});
