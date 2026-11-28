/**
 * Finding 4 (live-run-findings), Property 5: the full-form revocations URL is unchanged.
 * **Validates: Requirements 3.4**
 *
 * Observation-first: the oracle below is a copy of the original `secureUrl`-based handling of
 * GATEKEEPER_REVOCATIONS_URL. These tests MUST pass on the unfixed code and after the fix.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const SUFFIX = '/v1/revocations';
const PAY_TO = `0x${'ab'.repeat(20)}`;
const DID = 'did:jwk:eyJrdHkiOiJFQyJ9';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

/** Original behavior: trim, then `secureUrl`; `undefined` means rejected. */
function oracle(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const t = raw.trim();
  let url: URL;
  try {
    url = new URL(t);
  } catch {
    return undefined;
  }
  if (url.username !== '' || url.password !== '' || url.hash !== '') return undefined;
  if (url.protocol === 'https:') return url.href;
  if (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)) return url.href;
  return undefined;
}

function resolve(raw: string | undefined): { ok: true; url: string } | { ok: false; variable: string } {
  const env: Record<string, string | undefined> = {
    GATEKEEPER_PUBLIC_ORIGIN: 'http://localhost:8790',
    GATEKEEPER_PAY_TO: PAY_TO,
    GATEKEEPER_REGISTRY_DID: DID,
  };
  if (raw !== undefined) env['GATEKEEPER_REVOCATIONS_URL'] = raw;
  const result = loadConfig(env);
  return result.ok ? { ok: true, url: result.value.revocationsUrl } : { ok: false, variable: result.error.variable };
}

const label = fc.stringMatching(/^[a-z][a-z0-9]{0,8}$/);
const host = fc.oneof(
  label.map((l) => `https://${l}.example`),
  fc.constantFrom('http://localhost:8787', 'http://127.0.0.1:8787', 'https://registry.example:8443'),
);
const prefix = fc.array(label, { maxLength: 3 }).map((parts) => parts.map((p) => `/${p}`).join(''));

describe('full-form GATEKEEPER_REVOCATIONS_URL (Property 5)', () => {
  it('keeps every accepted full-form URL exactly as the original config resolved it', () => {
    fc.assert(
      fc.property(host, prefix, fc.constantFrom('', ' ', '  '), (h, p, pad) => {
        const raw = `${pad}${h}${p}${SUFFIX}${pad}`;
        const expected = oracle(raw);
        expect(expected).toBeDefined();
        expect(resolve(raw)).toEqual({ ok: true, url: expected });
      }),
      { numRuns: 100 },
    );
  });

  it('keeps rejecting every value the original config rejected, naming the variable', () => {
    const rejected = fc.oneof(
      fc.string({ maxLength: 40 }),
      label.map((l) => `ftp://${l}.example${SUFFIX}`),
      label.map((l) => `http://${l}.example${SUFFIX}`),
      label.map((l) => `https://user:pw@${l}.example${SUFFIX}`),
      label.map((l) => `https://${l}.example${SUFFIX}#frag`),
      fc.constantFrom('', '   ', 'not a url', 'javascript:alert(1)'),
    );
    fc.assert(
      fc.property(rejected, (raw) => {
        fc.pre(oracle(raw) === undefined);
        expect(resolve(raw)).toEqual({ ok: false, variable: 'GATEKEEPER_REVOCATIONS_URL' });
      }),
      { numRuns: 200 },
    );
  });

  it('keeps rejecting an unset variable', () => {
    expect(resolve(undefined)).toEqual({ ok: false, variable: 'GATEKEEPER_REVOCATIONS_URL' });
  });

  it('keeps the plain full form unchanged (example)', () => {
    expect(resolve('http://localhost:8787/v1/revocations')).toEqual({
      ok: true,
      url: 'http://localhost:8787/v1/revocations',
    });
  });
});
