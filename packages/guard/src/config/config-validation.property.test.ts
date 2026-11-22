// Feature: guard, Property 32
// Property 32: Configuration validation names every offender
// **Validates: Requirements 10.10, 13.1, 13.2, 13.3, 14.8**
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { loadGuardConfig } from './guard-config.js';
import { mergeConfigSources } from './merge.js';
import {
  MAX_STORE_PATH_LENGTH,
  VAR_AGENT_STORE,
  VAR_BOT_TOKEN,
  VAR_CHAT_ID,
  VAR_DEV,
  VAR_RELAY_ORIGIN,
  VAR_WALLET_URL,
} from './types.js';

type Where = 'file' | 'env' | 'both';

interface Slot {
  /** The effective value after merging (undefined or '' means unset). */
  readonly value: string | undefined;
  readonly where: Where;
  /** Junk placed in the file when the process environment also defines the variable. */
  readonly shadowed: string;
}

const slot = (value: fc.Arbitrary<string | undefined>): fc.Arbitrary<Slot> =>
  fc.record({
    value,
    where: fc.constantFrom<Where>('file', 'env', 'both'),
    shadowed: fc.constantFrom('', 'junk', 'http://evil.example/x', 'abc'),
  });

const host = fc.constantFrom('relay.example.com', 'example.org', 'a.b.test', '203.0.113.7');
const port = fc.option(fc.integer({ min: 1, max: 65535 }), { nil: undefined });
const withPort = (h: string, p: number | undefined): string => (p === undefined ? h : `${h}:${p}`);

const relayValue = fc.oneof(
  fc.constant(undefined),
  fc.constant(''),
  fc.tuple(host, port).map(([h, p]) => `https://${withPort(h, p)}`),
  fc.tuple(host, port).map(([h, p]) => `http://${withPort(h, p)}`),
  port.map((p) => `http://localhost${p === undefined ? '' : `:${p}`}`),
  fc.constantFrom('relay.example.com', 'not a url', '/relay', 'ftp://relay.example.com', 'https://relay.example.com/path', 'https://u:p@relay.example.com'),
);

const walletValue = fc.oneof(
  fc.constant(undefined),
  fc.constant(''),
  fc.tuple(host, fc.constantFrom('https', 'http')).map(([h, s]) => `${s}://${h}/wallet`),
  fc.constantFrom('wallet.example.com', 'not a url', '/wallet', 'ftp://wallet.example.com', 'mailto:a@b.c'),
);

const tokenValue = fc.oneof(fc.constant(undefined), fc.constant(''), fc.stringMatching(/^[A-Za-z0-9:_-]{1,40}$/));

const chatValue = fc.oneof(
  fc.constant(undefined),
  fc.constant(''),
  fc.integer({ min: -1_000_000_000_000, max: 1_000_000_000_000 }).map(String),
  fc.constantFrom('abc', '1.5', '12a', ' 7', '1e3', '--5', '+5'),
);

const storeValue = fc.oneof(
  fc.constant(undefined),
  fc.constant(''),
  fc.integer({ min: 1, max: MAX_STORE_PATH_LENGTH }).map((n) => 'a'.repeat(n)),
  fc.integer({ min: MAX_STORE_PATH_LENGTH + 1, max: MAX_STORE_PATH_LENGTH + 50 }).map((n) => 'a'.repeat(n)),
);

const devValue = fc.constantFrom<string | undefined>(undefined, '', '1', '0', 'yes', 'true', '2');

const isSet = (v: string | undefined): v is string => v !== undefined && v !== '';

function expectedOffenders(vars: Record<string, string | undefined>): string[] {
  const out: string[] = [];
  const get = (n: string): string | undefined => (isSet(vars[n]) ? vars[n] : undefined);
  const dev = get(VAR_DEV);
  if (dev !== undefined && dev !== '1' && dev !== '0') out.push(VAR_DEV);

  const relay = get(VAR_RELAY_ORIGIN);
  if (relay === undefined) out.push(VAR_RELAY_ORIGIN);
  else {
    const ok =
      /^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(relay) || (dev === '1' && /^http:\/\/localhost(:\d+)?$/.test(relay));
    if (!ok) out.push(VAR_RELAY_ORIGIN);
  }

  const wallet = get(VAR_WALLET_URL);
  if (wallet === undefined || !/^https?:\/\/[a-z0-9.-]+\//.test(wallet)) out.push(VAR_WALLET_URL);

  if (get(VAR_BOT_TOKEN) === undefined) out.push(VAR_BOT_TOKEN);

  const chat = get(VAR_CHAT_ID);
  if (chat === undefined || !/^-?\d+$/.test(chat)) out.push(VAR_CHAT_ID);

  const store = get(VAR_AGENT_STORE);
  if (store !== undefined && store.length > MAX_STORE_PATH_LENGTH) out.push(VAR_AGENT_STORE);
  return out;
}

function distribute(slots: Record<string, Slot>): { file: Record<string, string>; env: Record<string, string> } {
  const file: Record<string, string> = {};
  const env: Record<string, string> = {};
  for (const [name, s] of Object.entries(slots)) {
    if (s.value === undefined) continue;
    if (s.where === 'file') file[name] = s.value;
    else if (s.where === 'env') env[name] = s.value;
    else {
      // Both sources define it: the process environment wins, whatever the file says.
      env[name] = s.value;
      file[name] = s.shadowed;
    }
  }
  return { file, env };
}

describe('Property 32: configuration validation names every offender', () => {
  it('returns a valid config or an error listing every bad variable exactly once', () => {
    fc.assert(
      fc.property(
        fc.record({
          [VAR_RELAY_ORIGIN]: slot(relayValue),
          [VAR_WALLET_URL]: slot(walletValue),
          [VAR_BOT_TOKEN]: slot(tokenValue),
          [VAR_CHAT_ID]: slot(chatValue),
          [VAR_AGENT_STORE]: slot(storeValue),
          [VAR_DEV]: slot(devValue),
        }),
        (slots) => {
          const { file, env } = distribute(slots);
          const merged = mergeConfigSources(file, (n) => env[n]);

          // Effective values: environment wins when it is non-empty, otherwise the file.
          const effective: Record<string, string | undefined> = {};
          for (const name of Object.keys(slots)) effective[name] = merged[name];
          const expected = expectedOffenders(effective);

          const result = loadGuardConfig(merged);
          if (expected.length === 0) {
            expect(result.ok).toBe(true);
            return;
          }
          expect(result.ok).toBe(false);
          if (result.ok) return;
          const names = result.error.names ?? [];
          expect(new Set(names).size).toBe(names.length);
          expect([...names].sort()).toEqual([...expected].sort());
        },
      ),
      { numRuns: 300 },
    );
  });

  it('validates the cooldown and burst variables by range and names only the bad one', () => {
    const base = {
      [VAR_RELAY_ORIGIN]: 'https://relay.example.com',
      [VAR_WALLET_URL]: 'https://wallet.example.com/w',
      [VAR_BOT_TOKEN]: 't',
      [VAR_CHAT_ID]: '1',
    };
    const text = fc.oneof(
      fc.integer({ min: -5, max: 100_000 }).map(String),
      fc.constantFrom('', 'abc', '1.5', ' 3', '3 ', '07', '1e3'),
    );
    const inRange = (v: string, max: number): boolean => v === '' || (/^\d{1,6}$/.test(v) && Number(v) >= 1 && Number(v) <= max);
    fc.assert(
      fc.property(text, text, (cooldown, burst) => {
        const result = loadGuardConfig({ ...base, TTT_GUARD_RETRY_COOLDOWN: cooldown, TTT_GUARD_DENIAL_BURST: burst });
        const expected: string[] = [];
        if (!inRange(cooldown, 86400)) expected.push('TTT_GUARD_RETRY_COOLDOWN');
        if (!(burst.length <= 2 && inRange(burst, 20))) expected.push('TTT_GUARD_DENIAL_BURST');
        if (expected.length === 0) {
          expect(result.ok).toBe(true);
          return;
        }
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe('config_invalid');
          expect([...(result.error.names ?? [])].sort()).toEqual([...expected].sort());
        }
      }),
      { numRuns: 300 },
    );
  });

  it('reports a variable set in both sources by the process environment value only', () => {
    fc.assert(
      fc.property(fc.boolean(), (envIsGood) => {
        const good = 'https://relay.example.com';
        const bad = 'http://relay.example.com';
        const merged = mergeConfigSources(
          { [VAR_RELAY_ORIGIN]: envIsGood ? bad : good },
          (n) => (n === VAR_RELAY_ORIGIN ? (envIsGood ? good : bad) : undefined),
        );
        const full = {
          ...merged,
          [VAR_WALLET_URL]: 'https://wallet.example.com/w',
          [VAR_BOT_TOKEN]: 't',
          [VAR_CHAT_ID]: '1',
        };
        expect(loadGuardConfig(full).ok).toBe(envIsGood);
      }),
      { numRuns: 100 },
    );
  });
});
