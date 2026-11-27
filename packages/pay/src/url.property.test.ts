import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { validatePayUrl } from './url.js';

const RUNS = { numRuns: 300 };

const pathPart = fc.stringMatching(/^(\/[a-z0-9._~-]{0,12}){0,4}$/);
const query = fc.option(fc.stringMatching(/^[a-z0-9=&_-]{1,20}$/), { nil: undefined });
const fragment = fc.option(fc.stringMatching(/^[a-z0-9_-]{1,10}$/), { nil: undefined });
const port = fc.option(fc.integer({ min: 1, max: 65535 }), { nil: undefined });

const tail = fc.record({ path: pathPart, query, fragment });
const render = (t: { path: string; query: string | undefined; fragment: string | undefined }): string =>
  `${t.path}${t.query === undefined ? '' : `?${t.query}`}${t.fragment === undefined ? '' : `#${t.fragment}`}`;

const withPort = (p: number | undefined): string => (p === undefined ? '' : `:${p}`);

describe('Feature: agent-payments, Property 22: URL validation', () => {
  it('accepts every https URL with a domain host and returns its origin', () => {
    fc.assert(
      fc.property(fc.domain(), port, tail, (host, p, t) => {
        const input = `https://${host}${withPort(p)}${render(t)}`;
        const result = validatePayUrl(input);
        if (input.length > 2048) return;
        expect(result.ok, input).toBe(true);
        if (result.ok) {
          expect(result.value.origin).toBe(new URL(input).origin);
          expect(result.value.url.includes('#')).toBe(false);
          expect(result.value.url.startsWith(result.value.origin)).toBe(true);
        }
      }),
      RUNS,
    );
  });

  it('accepts http only on localhost and 127.0.0.1', () => {
    fc.assert(
      fc.property(fc.constantFrom('localhost', 'LOCALHOST', '127.0.0.1'), port, tail, (host, p, t) => {
        const result = validatePayUrl(`http://${host}${withPort(p)}${render(t)}`);
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.value.origin.startsWith('http://')).toBe(true);
      }),
      RUNS,
    );
  });

  it('refuses http on any other host', () => {
    fc.assert(
      fc.property(fc.domain(), port, tail, (host, p, t) => {
        expect(validatePayUrl(`http://${host}${withPort(p)}${render(t)}`).ok).toBe(false);
      }),
      RUNS,
    );
  });

  it('refuses user information whatever the scheme, host and path', () => {
    const user = fc.stringMatching(/^[a-z0-9]{0,8}$/);
    const password = fc.option(fc.stringMatching(/^[a-z0-9]{0,8}$/), { nil: undefined });
    fc.assert(
      fc.property(fc.constantFrom('https', 'http'), user, password, fc.constantFrom('localhost', 'shop.example'), tail, (scheme, u, pw, host, t) => {
        const info = pw === undefined ? u : `${u}:${pw}`;
        expect(validatePayUrl(`${scheme}://${info}@${host}${render(t)}`).ok).toBe(false);
      }),
      RUNS,
    );
  });

  it('refuses every other scheme', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('ftp', 'file', 'ws', 'wss', 'javascript', 'data', 'mailto', 'gopher', 'ssh', 'blob'),
        fc.domain(),
        tail,
        (scheme, host, t) => {
          expect(validatePayUrl(`${scheme}://${host}${render(t)}`).ok).toBe(false);
          expect(validatePayUrl(`${scheme}:${host}${render(t)}`).ok).toBe(false);
        },
      ),
      RUNS,
    );
  });

  it('refuses anything over 2048 characters', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 3000 }), (extra) => {
        const input = `https://shop.example/${'a'.repeat(2048 - 'https://shop.example/'.length + 1 + extra)}`;
        expect(validatePayUrl(input).ok).toBe(false);
      }),
      RUNS,
    );
  });

  it('never throws, and anything it accepts is an allowed form (any input)', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.webUrl(), fc.string({ unit: 'binary' }), fc.anything()), (input) => {
        const result = validatePayUrl(input);
        if (!result.ok) return;
        const url = new URL(result.value.url);
        const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
        expect(url.protocol === 'https:' || (url.protocol === 'http:' && loopback)).toBe(true);
        expect(url.username).toBe('');
        expect(url.password).toBe('');
        expect(typeof input === 'string' && input.length <= 2048).toBe(true);
        expect(url.origin).toBe(result.value.origin);
      }),
      { numRuns: 500 },
    );
  });
});
