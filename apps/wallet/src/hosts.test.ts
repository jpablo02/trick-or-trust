import { describe, expect, it, vi } from 'vitest';
import { HostNotAllowedError, createHostGuardedFetch, parseHostOrigin } from './hosts';

describe('parseHostOrigin', () => {
  it('accepts https origins', () => {
    expect(parseHostOrigin('https://clinic.example', false)).toEqual({ ok: true, value: 'https://clinic.example' });
    expect(parseHostOrigin('https://clinic.example:8443', false)).toEqual({
      ok: true,
      value: 'https://clinic.example:8443',
    });
  });

  it('accepts http on localhost only in dev', () => {
    expect(parseHostOrigin('http://localhost:3000', true)).toEqual({ ok: true, value: 'http://localhost:3000' });
    expect(parseHostOrigin('http://localhost:3000', false)).toMatchObject({ ok: false, error: 'scheme_not_allowed' });
    expect(parseHostOrigin('http://example.com', true)).toMatchObject({ ok: false, error: 'scheme_not_allowed' });
  });

  it.each([
    ['', 'empty'],
    ['not a url', 'invalid_url'],
    ['clinic.example', 'invalid_url'],
    ['ftp://clinic.example', 'scheme_not_allowed'],
    ['javascript:alert(1)', 'scheme_not_allowed'],
    ['https://user:pw@clinic.example', 'has_credentials'],
    ['https://clinic.example/path', 'has_path'],
    ['https://clinic.example/', 'has_path'],
    ['https://clinic.example?x=1', 'has_query'],
    ['https://clinic.example#frag', 'has_fragment'],
    ['https://clinic.example/?', 'has_query'],
  ])('rejects %j', (input, error) => {
    expect(parseHostOrigin(input, true)).toEqual({ ok: false, error });
  });

  it('rejects input over 253 characters', () => {
    const long = `https://${'a'.repeat(246)}`;
    expect(long.length).toBe(254);
    expect(parseHostOrigin(long, false)).toEqual({ ok: false, error: 'too_long' });
  });
});

describe('createHostGuardedFetch', () => {
  const hosts = new Set(['https://clinic.example']);
  const ok = () => new Response('ok');

  it('forwards requests to configured hosts', async () => {
    const raw = vi.fn(async () => ok());
    const f = createHostGuardedFetch(() => hosts, raw as unknown as typeof fetch, { timeoutMs: 1000 });
    const res = await f('https://clinic.example/slots?x=1');
    expect(await res.text()).toBe('ok');
    expect(raw).toHaveBeenCalledTimes(1);
  });

  it('blocks other origins before calling rawFetch, without retry', async () => {
    const raw = vi.fn(async () => ok());
    const f = createHostGuardedFetch(() => hosts, raw as unknown as typeof fetch, { timeoutMs: 1000 });
    for (const target of ['https://evil.example/', 'http://clinic.example/', 'https://clinic.example.evil.io/', 'nope']) {
      await expect(f(target)).rejects.toBeInstanceOf(HostNotAllowedError);
    }
    await expect(f(new URL('https://evil.example/x'))).rejects.toBeInstanceOf(HostNotAllowedError);
    await expect(f(new Request('https://evil.example/x'))).rejects.toBeInstanceOf(HostNotAllowedError);
    expect(raw).not.toHaveBeenCalled();
  });

  it('reads the current host set on every call', async () => {
    const current = new Set<string>();
    const raw = vi.fn(async () => ok());
    const f = createHostGuardedFetch(() => current, raw as unknown as typeof fetch, { timeoutMs: 1000 });
    await expect(f('https://clinic.example/')).rejects.toBeInstanceOf(HostNotAllowedError);
    current.add('https://clinic.example');
    await f('https://clinic.example/');
    expect(raw).toHaveBeenCalledTimes(1);
  });

  it('does not retry when rawFetch fails', async () => {
    const raw = vi.fn(async () => {
      throw new TypeError('network');
    });
    const f = createHostGuardedFetch(() => hosts, raw as unknown as typeof fetch, { timeoutMs: 1000 });
    await expect(f('https://clinic.example/')).rejects.toThrow('network');
    expect(raw).toHaveBeenCalledTimes(1);
  });

  it('aborts the call after the timeout', async () => {
    const raw = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const f = createHostGuardedFetch(() => hosts, raw as unknown as typeof fetch, { timeoutMs: 20 });
    await expect(f('https://clinic.example/')).rejects.toThrow('aborted');
    expect(raw).toHaveBeenCalledTimes(1);
  });

  it('propagates a caller abort signal', async () => {
    const raw = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const f = createHostGuardedFetch(() => hosts, raw as unknown as typeof fetch, { timeoutMs: 5000 });
    const ac = new AbortController();
    const p = f('https://clinic.example/', { signal: ac.signal });
    ac.abort();
    await expect(p).rejects.toThrow('aborted');
  });
});
