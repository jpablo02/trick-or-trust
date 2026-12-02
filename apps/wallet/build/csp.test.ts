import { describe, expect, it } from 'vitest';
import { BASE_SEPOLIA_EXPLORER_ORIGIN } from '../src/hosts.js';
import { buildCsp, CspConfigError, parseDemoHosts } from './csp.js';

const REG = 'https://registry.example.com';
const directive = (csp: string, name: string): string[] =>
  (csp.split('; ').find((d) => d.startsWith(`${name} `)) ?? '').split(' ').slice(1);

describe('buildCsp (production)', () => {
  const csp = buildCsp({ registryOrigin: REG, demoHosts: ['https://clinic.example.com'], dev: false });

  it('limits scripts to the Wallet origin and never allows eval', () => {
    expect(directive(csp, 'script-src')).toEqual(["'self'"]);
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toContain('unsafe-inline');
  });

  it('lists self, the built-in explorer, the Registry and the demo hosts in connect-src, and nothing else', () => {
    expect(directive(csp, 'connect-src')).toEqual(["'self'", BASE_SEPOLIA_EXPLORER_ORIGIN, REG, 'https://clinic.example.com']);
  });

  it('serves every asset type from self only', () => {
    for (const d of ['img-src', 'style-src', 'font-src', 'manifest-src', 'worker-src', 'media-src']) {
      expect(directive(csp, d)).toEqual(["'self'"]);
    }
    expect(directive(csp, 'default-src')).toEqual(["'none'"]);
    expect(directive(csp, 'object-src')).toEqual(["'none'"]);
  });

  it('normalizes origins and drops duplicates', () => {
    const c = buildCsp({ registryOrigin: REG, demoHosts: [REG, 'https://A.example.com'], dev: false });
    expect(directive(c, 'connect-src')).toEqual(["'self'", BASE_SEPOLIA_EXPLORER_ORIGIN, REG, 'https://a.example.com']);
  });

  it('omits the Registry when it is not configured, and keeps the built-in explorer', () => {
    expect(directive(buildCsp({ registryOrigin: '', demoHosts: [], dev: false }), 'connect-src')).toEqual(["'self'", BASE_SEPOLIA_EXPLORER_ORIGIN]);
  });

  it('rejects invalid origins, so nothing unsafe reaches a directive', () => {
    for (const bad of ['http://registry.example.com', 'https://x.com/path', 'https://x.com; script-src *', '*']) {
      expect(() => buildCsp({ registryOrigin: bad, demoHosts: [], dev: false })).toThrow(CspConfigError);
      expect(() => buildCsp({ registryOrigin: REG, demoHosts: [bad], dev: false })).toThrow(CspConfigError);
    }
  });
});

describe('buildCsp (dev)', () => {
  const csp = buildCsp({ registryOrigin: 'http://localhost:8787', demoHosts: [], dev: true });

  it('allows HMR websocket and the React Refresh preamble, still without eval', () => {
    expect(directive(csp, 'connect-src')).toContain('ws://localhost:*');
    expect(directive(csp, 'script-src')).toContain("'unsafe-inline'");
    expect(csp).not.toContain('unsafe-eval');
  });
});

describe('parseDemoHosts', () => {
  it('splits, trims and validates a comma-separated list', () => {
    expect(parseDemoHosts(' https://a.example.com , ,https://b.example.com ', false)).toEqual([
      'https://a.example.com',
      'https://b.example.com',
    ]);
    expect(parseDemoHosts(undefined, false)).toEqual([]);
    expect(parseDemoHosts('', false)).toEqual([]);
  });

  it('throws on an invalid entry and on http outside dev', () => {
    expect(() => parseDemoHosts('https://a.example.com,ftp://x', false)).toThrow(CspConfigError);
    expect(() => parseDemoHosts('http://localhost:3000', false)).toThrow(CspConfigError);
    expect(parseDemoHosts('http://localhost:3000', true)).toEqual(['http://localhost:3000']);
  });
});
