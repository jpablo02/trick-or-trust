import { describe, expect, it } from 'vitest';
import { validatePayUrl } from './url.js';

const ok = (url: string) => {
  const result = validatePayUrl(url);
  if (!result.ok) throw new Error(`expected ok for ${url}`);
  return result.value;
};

describe('validatePayUrl', () => {
  it('accepts https and returns the canonical origin without the path', () => {
    expect(ok('https://Shop.Example:443/a/b?c=d#frag')).toEqual({
      url: 'https://shop.example/a/b?c=d',
      origin: 'https://shop.example',
    });
    expect(ok('https://shop.example:8443/x').origin).toBe('https://shop.example:8443');
  });

  it('accepts http only for localhost and 127.0.0.1', () => {
    expect(ok('http://localhost:4021/paid').origin).toBe('http://localhost:4021');
    expect(ok('http://127.0.0.1:4021/paid').origin).toBe('http://127.0.0.1:4021');
    expect(ok('http://LOCALHOST/paid').origin).toBe('http://localhost');
    for (const url of ['http://shop.example/', 'http://127.0.0.2/', 'http://localhost.evil.example/', 'http://[::1]/', 'http://0.0.0.0/']) {
      expect(validatePayUrl(url), url).toEqual({ ok: false, code: 'url_invalid' });
    }
  });

  it('refuses user information in every spelling', () => {
    for (const url of [
      'https://user@shop.example/',
      'https://user:pw@shop.example/',
      'https://@shop.example/',
      'https://:@shop.example/',
      'http://user@localhost/',
    ]) {
      expect(validatePayUrl(url), url).toEqual({ ok: false, code: 'url_invalid' });
    }
  });

  it('reads a backslash as the start of the path, so the host is the one before it', () => {
    expect(ok('https://shop.example\\@evil.example/')).toEqual({
      url: 'https://shop.example/@evil.example/',
      origin: 'https://shop.example',
    });
  });

  it('refuses other schemes', () => {
    for (const url of ['ftp://shop.example/', 'file:///etc/passwd', 'javascript:alert(1)', 'wss://shop.example/', 'data:text/plain,x', 'mailto:a@b.c']) {
      expect(validatePayUrl(url), url).toEqual({ ok: false, code: 'url_invalid' });
    }
  });

  it('refuses over-long, empty, spaced and control-character input', () => {
    expect(validatePayUrl(`https://shop.example/${'a'.repeat(2048)}`).ok).toBe(false);
    expect(validatePayUrl(`https://shop.example/${'a'.repeat(2048 - 'https://shop.example/'.length)}`).ok).toBe(true);
    for (const url of ['', ' ', 'https://shop.example/ a', 'https://shop.example/\n', 'https://shop.ex\tample/', 'https://shop.example/\u0000', 'not a url', '//shop.example/']) {
      expect(validatePayUrl(url), JSON.stringify(url)).toEqual({ ok: false, code: 'url_invalid' });
    }
  });

  it('refuses a value that is not a string', () => {
    for (const value of [undefined, null, 5, {}, [], ['https://shop.example/'], true]) {
      expect(validatePayUrl(value)).toEqual({ ok: false, code: 'url_invalid' });
    }
  });
});
