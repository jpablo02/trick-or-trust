// Preservation (Property 2 / 10), config part. Passes on unfixed code and must keep passing after the fix:
// with TTT_GUARD_RETRY_COOLDOWN and TTT_GUARD_DENIAL_BURST unset, every existing variable and value gives
// the same result as today. Only the existing fields are compared, so new optional fields do not matter.
// **Validates: Requirements 3.7**
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { loadGuardConfig } from './guard-config.js';

const opt = <T>(arb: fc.Arbitrary<T>): fc.Arbitrary<T | undefined> => fc.oneof(arb, fc.constant(undefined));

const arbMerged = fc.record({
  relay: opt(
    fc.constantFrom(
      'https://relay.example.com',
      'http://localhost:8787',
      'http://relay.example.com',
      'https://relay.example.com/x',
      'https://relay.example.com?q=1',
      'ftp://relay.example.com',
      'not a url',
      '',
    ),
  ),
  wallet: opt(fc.constantFrom('https://wallet.example.com/app', 'http://wallet.test', 'ftp://w', 'nope', '')),
  token: opt(fc.constantFrom('tok-123', '')),
  chat: opt(fc.constantFrom('42', '-100123', 'abc', '', '1'.repeat(21), '4 2')),
  dev: opt(fc.constantFrom('1', '0', '2', 'true', '')),
  store: opt(fc.constantFrom('/store', 'x'.repeat(4096), 'x'.repeat(4097))),
  policy: opt(fc.constantFrom('/p.json', '')),
  revocations: opt(fc.constantFrom('/r.json')),
  log: opt(fc.constantFrom('/l.log')),
  root: opt(fc.constantFrom('/w')),
});

type Raw = typeof arbMerged extends fc.Arbitrary<infer T> ? T : never;

function toMerged(r: Raw): Record<string, string> {
  const pairs: [string, string | undefined][] = [
    ['TTT_RELAY_ORIGIN', r.relay],
    ['TTT_WALLET_URL', r.wallet],
    ['TTT_TELEGRAM_BOT_TOKEN', r.token],
    ['TTT_TELEGRAM_CHAT_ID', r.chat],
    ['TTT_GUARD_DEV', r.dev],
    ['TTT_AGENT_STORE', r.store],
    ['TTT_GUARD_POLICY', r.policy],
    ['TTT_GUARD_REVOCATIONS', r.revocations],
    ['TTT_GUARD_LOG', r.log],
    ['TTT_WORKSPACE_ROOT', r.root],
  ];
  return Object.fromEntries(pairs.filter((p): p is [string, string] => p[1] !== undefined));
}

function origin(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

/** Independent statement of today's rules. */
function expected(m: Record<string, string>, root?: string) {
  const missing: string[] = [];
  const invalid: string[] = [];
  let insecure = false;
  const dev = m['TTT_GUARD_DEV'] === '1';
  if (m['TTT_GUARD_DEV'] !== undefined && !['0', '1'].includes(m['TTT_GUARD_DEV'])) invalid.push('TTT_GUARD_DEV');
  const need = (n: string): string | undefined => {
    const v = m[n];
    if (v === undefined || v === '') {
      missing.push(n);
      return undefined;
    }
    return v;
  };

  const relay = need('TTT_RELAY_ORIGIN');
  let relayOrigin = '';
  if (relay !== undefined) {
    const u = origin(relay);
    const extras =
      u !== undefined && ((u.pathname !== '/' && u.pathname !== '') || u.search !== '' || u.hash !== '' || u.username !== '' || u.password !== '');
    if (u === undefined || extras) invalid.push('TTT_RELAY_ORIGIN');
    else if (u.protocol === 'https:' || (dev && u.protocol === 'http:' && u.hostname === 'localhost')) relayOrigin = u.origin;
    else if (u.protocol === 'http:') {
      insecure = true;
      invalid.push('TTT_RELAY_ORIGIN');
    } else invalid.push('TTT_RELAY_ORIGIN');
  }
  const wallet = need('TTT_WALLET_URL');
  if (wallet !== undefined) {
    const u = origin(wallet);
    if (u === undefined || (u.protocol !== 'https:' && u.protocol !== 'http:')) invalid.push('TTT_WALLET_URL');
  }
  const token = need('TTT_TELEGRAM_BOT_TOKEN');
  const chat = need('TTT_TELEGRAM_CHAT_ID');
  if (chat !== undefined && !/^-?\d{1,20}$/.test(chat)) invalid.push('TTT_TELEGRAM_CHAT_ID');
  const store = m['TTT_AGENT_STORE'];
  if (store !== undefined && store.length > 4096) invalid.push('TTT_AGENT_STORE');

  if (missing.length > 0 || invalid.length > 0) {
    const code = missing.length > 0 ? 'config_missing' : insecure && invalid.length === 1 ? 'relay_origin_insecure' : 'config_invalid';
    return { ok: false as const, code, names: [...missing, ...invalid] };
  }
  return {
    ok: true as const,
    value: {
      relayOrigin,
      walletUrl: wallet,
      telegramBotToken: token,
      telegramChatId: chat,
      dev,
      agentStore: store,
      policyPath: m['TTT_GUARD_POLICY'],
      revocationsPath: m['TTT_GUARD_REVOCATIONS'],
      logPath: m['TTT_GUARD_LOG'],
      workspaceRoot: root ?? m['TTT_WORKSPACE_ROOT'],
    },
  };
}

describe('Preservation: loadGuardConfig for every existing variable', () => {
  it('gives the same result as today when the new variables are unset', () => {
    fc.assert(
      fc.property(arbMerged, opt(fc.constant('/resolved')), (raw, root) => {
        const merged = toMerged(raw);
        const got = loadGuardConfig(merged, root);
        const want = expected(merged, root);
        if (!want.ok) {
          expect(got.ok).toBe(false);
          if (!got.ok) {
            expect(got.error.code).toBe(want.code);
            expect(got.error.names).toEqual(want.names);
          }
          return;
        }
        expect(got.ok).toBe(true);
        if (!got.ok) return;
        const v = got.value;
        expect(v.relayOrigin).toBe(want.value.relayOrigin);
        expect(v.walletUrl).toBe(want.value.walletUrl);
        expect(v.telegramBotToken).toBe(want.value.telegramBotToken);
        expect(v.telegramChatId).toBe(want.value.telegramChatId);
        expect(v.dev).toBe(want.value.dev);
        expect(v.agentStore).toBe(want.value.agentStore);
        expect(v.policyPath).toBe(want.value.policyPath);
        expect(v.revocationsPath).toBe(want.value.revocationsPath);
        expect(v.logPath).toBe(want.value.logPath);
        expect(v.workspaceRoot).toBe(want.value.workspaceRoot);
      }),
      { numRuns: 300 },
    );
  });

  it('a complete valid configuration is accepted', () => {
    const r = loadGuardConfig({
      TTT_RELAY_ORIGIN: 'https://relay.example.com',
      TTT_WALLET_URL: 'https://wallet.example.com/app',
      TTT_TELEGRAM_BOT_TOKEN: 'tok-123',
      TTT_TELEGRAM_CHAT_ID: '42',
    });
    expect(r.ok).toBe(true);
  });
});
