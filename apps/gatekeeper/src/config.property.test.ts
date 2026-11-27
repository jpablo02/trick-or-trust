/**
 * Finding 4 (live-run-findings), Property 4: one revocations URL for the base and the full form.
 * **Validates: Requirements 1.4, 2.4**
 *
 * Exploration test: it MUST fail on the unfixed config, which only validates the URL and
 * never appends `/v1/revocations`.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { revocationPorts } from './adapters.js';
import { loadConfig } from './config.js';

const SUFFIX = '/v1/revocations';
const PAY_TO = `0x${'ab'.repeat(20)}`;
const DID = 'did:jwk:eyJrdHkiOiJFQyJ9';

function resolve(raw: string): { ok: true; url: string } | { ok: false; variable: string } {
  const result = loadConfig({
    GATEKEEPER_PUBLIC_ORIGIN: 'http://localhost:8790',
    GATEKEEPER_PAY_TO: PAY_TO,
    GATEKEEPER_REGISTRY_DID: DID,
    GATEKEEPER_REVOCATIONS_URL: raw,
  });
  return result.ok ? { ok: true, url: result.value.revocationsUrl } : { ok: false, variable: result.error.variable };
}

const label = fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/);
const host = fc.oneof(
  label.map((l) => `https://${l}.example`),
  fc.constantFrom('http://localhost:8787', 'http://127.0.0.1:8787', 'https://registry.example:8443'),
);
const prefix = fc.array(label, { maxLength: 3 }).map((parts) => parts.map((p) => `/${p}`).join(''));
const slashes = fc.integer({ min: 0, max: 3 }).map((n) => '/'.repeat(n));

describe('GATEKEEPER_REVOCATIONS_URL resolution (Property 4)', () => {
  it('resolves the base form and the full form (with or without trailing slashes) to one URL ending in /v1/revocations', () => {
    fc.assert(
      fc.property(host, prefix, slashes, slashes, (h, p, s1, s2) => {
        const base = resolve(`${h}${p}${s1}`);
        const full = resolve(`${h}${p}${SUFFIX}${s2}`);
        expect(base.ok && full.ok).toBe(true);
        if (!base.ok || !full.ok) return;
        expect(base.url).toBe(full.url);
        expect(new URL(base.url).pathname.endsWith(SUFFIX)).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it.each([
    ['malformed', 'not a url'],
    ['non-HTTP(S)', 'ftp://registry.example'],
    ['user information', 'https://user:pw@registry.example'],
    ['fragment', 'https://registry.example/#x'],
    ['plain http on a non-local host', 'http://registry.example'],
  ])('still fails closed naming GATEKEEPER_REVOCATIONS_URL: %s', (_name, raw) => {
    expect(resolve(raw)).toEqual({ ok: false, variable: 'GATEKEEPER_REVOCATIONS_URL' });
  });

  it('a base URL reaches a fake registry that serves only /v1/revocations', async () => {
    const requested: string[] = [];
    const fakeFetch = ((input: string | URL | Request) => {
      const url = new URL(String(input));
      requested.push(url.href);
      const served = url.pathname === SUFFIX;
      return Promise.resolve(new Response(served ? 'list' : 'not found', { status: served ? 200 : 404 }));
    }) as typeof fetch;

    const resolved = resolve('http://localhost:8787');
    if (!resolved.ok) throw new Error(resolved.variable);
    const ports = revocationPorts({ clock: () => 0, fetch: fakeFetch });
    const fetched = await ports.fetchList(DID, new AbortController().signal, resolved.url);

    expect(requested).toHaveLength(1);
    expect(new URL(requested[0] as string).pathname).toBe(SUFFIX);
    expect(fetched?.status).toBe(200);
  });
});
