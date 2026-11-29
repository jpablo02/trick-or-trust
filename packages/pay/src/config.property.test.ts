// Feature: one-qr-connect, Property 4: TTT_SHOP_ORIGIN normalizes like a mandate counterparty.
// Validates: one-qr-connect Requirements 2.11, 2.13, 2.14
import { canonicalOrigin } from '@trick-or-trust/seal';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { loadPayConfig, loadPayConfigFromSources, SHOP_ORIGIN_INVALID } from './config.js';
import { createMemoryPayFs } from './testing/memory-fs.js';

const NAME = 'TTT_SHOP_ORIGIN';
const GUARD_ENV_FILE = '/home/bob/.trick-or-trust/guard.env';

const originLike = fc
  .record({
    scheme: fc.constantFrom('https://', 'HTTPS://', 'Https://', 'http://', 'HTTP://', 'ftp://', 'javascript:', 'file://', ''),
    userinfo: fc.constantFrom('', 'u@', 'u:p@', '@'),
    host: fc.constantFrom('shop.example', 'Shop.Example', 'SHOP.EXAMPLE.', 'localhost', '127.0.0.1', '[::1]', 'bad host', 'a_b.example', ''),
    port: fc.constantFrom('', ':443', ':80', ':8443', ':8080', ':0', ':65536', ':abc'),
    path: fc.constantFrom('', '/', '//', '/library', '/library/', '/a/b?x=1'),
    query: fc.constantFrom('', '?a=1', '?'),
    hash: fc.constantFrom('', '#f', '#'),
  })
  .map((r) => `${r.scheme}${r.userinfo}${r.host}${r.port}${r.path}${r.query}${r.hash}`);

// Non-empty only: the empty string means "unset" (checked separately).
const rawValue = fc.oneof(originLike, fc.string({ maxLength: 40 }), fc.string({ minLength: 2049, maxLength: 2100 })).filter((s) => s !== '');

// Values that survive the settings-file line format untouched: one line, no quotes, comments or edge whitespace.
const fileSafe = originLike.filter((s) => s !== '' && /^[^\s"'#\\]+$/.test(s));

const proc = (env: Record<string, string>) => ({ env: (name: string) => env[name] });

describe('Feature: one-qr-connect, Property 4: TTT_SHOP_ORIGIN normalizes like a mandate counterparty', () => {
  it('normalizes a value iff canonicalOrigin accepts it; otherwise the marker, and the load succeeds with every other field unchanged', () => {
    const baseline = loadPayConfig({});
    expect(baseline.ok).toBe(true);
    if (!baseline.ok) return;
    const { shopOrigin: _unset, ...baselineRest } = baseline.value;
    fc.assert(
      fc.property(rawValue, (raw) => {
        const expected = canonicalOrigin(raw);
        const result = loadPayConfig({ [NAME]: raw });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value.shopOrigin).toBe(expected.ok ? expected.value : SHOP_ORIGIN_INVALID);
        const { shopOrigin: _s, ...rest } = result.value;
        expect(rest).toEqual(baselineRest);
      }),
      { numRuns: 300 },
    );
  });

  it('unset or empty gives undefined', () => {
    for (const merged of [{}, { [NAME]: '' }]) {
      const result = loadPayConfig(merged);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value.shopOrigin).toBeUndefined();
    }
  });

  it('reads the value from the Guard_Env_File the same way, and the environment value wins', async () => {
    await fc.assert(
      fc.asyncProperty(fileSafe, fileSafe, async (fromFile, fromEnv) => {
        const fs = createMemoryPayFs();
        fs.seed(GUARD_ENV_FILE, `${NAME}=${fromFile}\n`);

        const onlyFile = await loadPayConfigFromSources({ fs, proc: proc({}) });
        const fileExpected = canonicalOrigin(fromFile);
        if (fileExpected.ok) {
          expect(onlyFile.ok && onlyFile.value.shopOrigin).toBe(fileExpected.value);
        } else {
          expect(onlyFile.ok && onlyFile.value.shopOrigin).toBe(SHOP_ORIGIN_INVALID);
        }

        const both = await loadPayConfigFromSources({ fs, proc: proc({ [NAME]: fromEnv }) });
        const envExpected = canonicalOrigin(fromEnv);
        if (envExpected.ok) {
          expect(both.ok && both.value.shopOrigin).toBe(envExpected.value);
        } else {
          expect(both.ok && both.value.shopOrigin).toBe(SHOP_ORIGIN_INVALID);
        }
      }),
      { numRuns: 150 },
    );
  });
});
