import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import {
  ENTRY_LIFETIME_MS,
  MAX_BODY_BYTES,
  POLL_HOLD_MS,
  PURGE_INTERVAL_MS,
} from './constants.js';

describe('constants', () => {
  it('match the spec values', () => {
    expect(MAX_BODY_BYTES).toBe(8192);
    expect(ENTRY_LIFETIME_MS).toBe(300_000);
    expect(POLL_HOLD_MS).toBe(25_000);
    expect(PURGE_INTERVAL_MS).toBe(30_000);
  });
});

describe('loadConfig', () => {
  it('applies defaults to an empty environment', () => {
    const r = loadConfig({});
    expect(r).toEqual({
      ok: true,
      value: { port: 8788, allowedOrigins: [], rateLimitPerMinute: 120, maxChallenges: 1000, maxPolls: 200 },
    });
  });

  it('reads every variable', () => {
    const r = loadConfig({
      PORT: '9000',
      RELAY_ALLOWED_ORIGINS: 'https://wallet.example.com, http://localhost:5173',
      RELAY_RATE_LIMIT_PER_MINUTE: '10000',
      RELAY_MAX_CHALLENGES: '100000',
      RELAY_MAX_POLLS: '1',
    });
    expect(r).toEqual({
      ok: true,
      value: {
        port: 9000,
        allowedOrigins: ['https://wallet.example.com', 'http://localhost:5173'],
        rateLimitPerMinute: 10_000,
        maxChallenges: 100_000,
        maxPolls: 1,
      },
    });
  });

  it.each([
    ['PORT', '0'],
    ['PORT', '65536'],
    ['PORT', 'abc'],
    ['PORT', ''],
    ['RELAY_RATE_LIMIT_PER_MINUTE', '0'],
    ['RELAY_RATE_LIMIT_PER_MINUTE', '10001'],
    ['RELAY_RATE_LIMIT_PER_MINUTE', '1.5'],
    ['RELAY_MAX_CHALLENGES', '0'],
    ['RELAY_MAX_CHALLENGES', '100001'],
    ['RELAY_MAX_CHALLENGES', '-1'],
    ['RELAY_MAX_POLLS', '0'],
    ['RELAY_MAX_POLLS', '10001'],
    ['RELAY_ALLOWED_ORIGINS', 'not a url'],
    ['RELAY_ALLOWED_ORIGINS', 'https://a.example.com/path'],
    ['RELAY_ALLOWED_ORIGINS', 'https://a.example.com/'],
    ['RELAY_ALLOWED_ORIGINS', 'ftp://a.example.com'],
    ['RELAY_ALLOWED_ORIGINS', 'https://a.example.com,,https://b.example.com'],
  ])('rejects %s=%j naming only the variable', (name, value) => {
    const r = loadConfig({ [name]: value });
    expect(r).toEqual({ ok: false, error: { variable: name } });
    expect(JSON.stringify(r)).not.toContain(value === '' ? '\u0000' : value);
  });

  it('reports only one offending variable', () => {
    const r = loadConfig({ PORT: 'x', RELAY_MAX_POLLS: '0' });
    expect(r).toEqual({ ok: false, error: { variable: 'PORT' } });
  });
});
