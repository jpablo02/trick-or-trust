// Feature: live-run-findings, finding 4: TTT_REVOCATIONS_URL accepts the base URL and the full `.../v1/revocations` URL.
// Validates: live-run-findings Requirements 2.4, 3.4
import { NetworkError, type Network } from '@trick-or-trust/guard';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadPayConfig } from './config.js';
import { syncRevocations } from './revocations.js';
import { NOW } from './testing/arbitraries.js';
import { makeKey, type TestKey } from './testing/credentials.js';
import { createMemoryPayFs } from './testing/memory-fs.js';

let owner: TestKey;

beforeAll(async () => {
  owner = await makeKey();
});

/** The URL the pay tool asks for with `TTT_REVOCATIONS_URL=raw`, or `undefined` when the setting is refused or nothing is asked. */
async function requestUrlOf(raw: string): Promise<string | undefined> {
  const config = loadPayConfig({ TTT_REVOCATIONS_URL: raw });
  if (!config.ok || config.value.revocationsUrl === undefined) return undefined;
  const seen: string[] = [];
  const net: Network = {
    async request(req) {
      seen.push(req.url);
      throw new NetworkError('connect');
    },
  };
  await syncRevocations(
    { fs: createMemoryPayFs(), net, clock: { now: () => NOW } },
    { baseUrl: config.value.revocationsUrl, storeDir: '/store', revocationsPath: undefined, ownerDid: owner.did },
  );
  return seen[0];
}

const SUFFIX = '/v1/revocations';
const hosts = fc.constantFrom(
  'https://registry.example',
  'https://registry.example:8443',
  'http://localhost:8787',
  'http://127.0.0.1:8787',
);
const prefixes = fc.array(fc.stringMatching(/^[a-z0-9]{1,6}$/), { maxLength: 2 }).map((s) => s.map((x) => `/${x}`).join(''));
const slashes = fc.integer({ min: 0, max: 3 }).map((n) => '/'.repeat(n));

describe('Feature: live-run-findings, Property 4: both TTT_REVOCATIONS_URL forms give the same request URL', () => {
  it('the base form and the full form, with or without trailing slashes, ask for the same URL', async () => {
    await fc.assert(
      fc.asyncProperty(hosts, prefixes, slashes, slashes, async (host, prefix, slashA, slashB) => {
        const base = await requestUrlOf(`${host}${prefix}${slashA}`);
        const full = await requestUrlOf(`${host}${prefix}${SUFFIX}${slashB}`);
        const expected = `${host}${prefix}${SUFFIX}?did=${encodeURIComponent(owner.did)}`;
        expect(base).toBe(expected);
        expect(full).toBe(expected);
      }),
      { numRuns: 100 },
    );
  });
});

// Oracle: the validation and the request URL of the pay tool before this fix.
function oldParse(raw: string): string | undefined | 'invalid' {
  if (raw === '') return undefined;
  if (raw.length > 2048) return 'invalid';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'invalid';
  }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return 'invalid';
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') return 'invalid';
  return url.origin + (url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, ''));
}

const rawUrls = fc
  .record({
    scheme: fc.constantFrom('https://', 'http://', 'ftp://', 'javascript:', ''),
    userinfo: fc.constantFrom('', 'u@', 'u:p@'),
    host: fc.constantFrom('registry.example', 'localhost:8787', '127.0.0.1', '[::1]:8787', 'evil.example', 'bad host', ''),
    path: fc.constantFrom('', '/', '//', '/registry', '/registry/', '/v1/revocations', '/a/v1/revocations//', '/v1/revocations/x'),
    query: fc.constantFrom('', '?a=1', '?'),
    hash: fc.constantFrom('', '#f', '#'),
  })
  .map((r) => `${r.scheme}${r.userinfo}${r.host}${r.path}${r.query}${r.hash}`);
const rawAny = fc.oneof(rawUrls, fc.string({ maxLength: 40 }), fc.string({ minLength: 2049, maxLength: 2060 }));

describe('Feature: live-run-findings, Preservation: what the pay tool refused stays refused', () => {
  it('refuses everything it refused before, and base-form values ask for the same URL', async () => {
    await fc.assert(
      fc.asyncProperty(rawAny, async (raw) => {
        const old = oldParse(raw);
        const config = loadPayConfig({ TTT_REVOCATIONS_URL: raw });
        if (old === 'invalid') {
          expect(config.ok).toBe(false);
          return;
        }
        if (old === undefined) return;
        const path = new URL(old).pathname.replace(/\/+$/, '');
        if (path.endsWith(SUFFIX)) return; // full form: new behaviour, covered by Property 4
        expect(config.ok).toBe(true);
        expect(await requestUrlOf(raw)).toBe(`${old}${SUFFIX}?did=${encodeURIComponent(owner.did)}`);
      }),
      { numRuns: 300 },
    );
  });

  it('a host named `v1` with path `/revocations` is a base URL, not the full form (flaky counterexample)', async () => {
    // `https:///v1/revocations` parses to host `v1`, path `/revocations`.
    expect(await requestUrlOf('https:///v1/revocations')).toBe(`https://v1/revocations${SUFFIX}?did=${encodeURIComponent(owner.did)}`);
  });

  it('a full-form value is accepted and a refused one stays refused', () => {
    expect(loadPayConfig({ TTT_REVOCATIONS_URL: 'https://registry.example/v1/revocations/' }).ok).toBe(true);
    for (const bad of ['http://registry.example/v1/revocations', 'https://u:p@registry.example/v1/revocations', 'https://registry.example/v1/revocations?x=1', 'https://registry.example/v1/revocations#f']) {
      expect(loadPayConfig({ TTT_REVOCATIONS_URL: bad }).ok).toBe(false);
    }
  });
});
