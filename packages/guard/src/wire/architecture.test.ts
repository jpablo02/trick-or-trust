import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Requirement 22.3: the wire subpath is browser-safe and the Seal never depends on the Guard or Relay.

const WIRE_DIR = fileURLToPath(new URL('.', import.meta.url));
const SEAL_SRC = resolve(WIRE_DIR, '..', '..', '..', 'seal', 'src');
const SEAL_PKG = resolve(SEAL_SRC, '..', 'package.json');

const listTs = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules') return [];
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return listTs(full);
    return name.endsWith('.ts') ? [full] : [];
  });

const specifiers = (text: string): string[] => {
  const found: string[] = [];
  const patterns = [
    /\bfrom\s+['"]([^'"]+)['"]/g,
    /\bimport\s+['"]([^'"]+)['"]/g,
    /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of patterns) for (const m of text.matchAll(re)) found.push(m[1] as string);
  return found;
};

const NODE_BUILTINS = new Set(
  [
    'assert', 'buffer', 'child_process', 'cluster', 'crypto', 'dgram', 'dns', 'events', 'fs', 'http',
    'http2', 'https', 'net', 'os', 'path', 'perf_hooks', 'process', 'querystring', 'readline',
    'stream', 'string_decoder', 'timers', 'tls', 'tty', 'url', 'util', 'vm', 'worker_threads', 'zlib',
  ],
);

const isNodeSpecifier = (spec: string): boolean =>
  spec.startsWith('node:') || NODE_BUILTINS.has(spec.split('/')[0] as string);

const wireSources = listTs(WIRE_DIR).filter((f) => !f.endsWith('.test.ts'));

describe('architecture: guard wire subpath (Requirement 22.3)', () => {
  it('scans a non-empty set of wire sources', () => {
    expect(wireSources.length).toBeGreaterThanOrEqual(4);
  });
  it('covers the agent-payments wire files', () => {
    const names = wireSources.map((f) => f.slice(f.lastIndexOf(sep) + 1));
    expect(names).toContain('payment-purpose.ts');
    expect(names).toContain('mandate-payload.ts');
  });

  it('imports nothing from node:*', () => {
    for (const file of wireSources) {
      for (const spec of specifiers(readFileSync(file, 'utf8'))) {
        expect(isNodeSpecifier(spec), `${file} imports ${spec}`).toBe(false);
      }
    }
  });

  it('imports nothing outside @trick-or-trust/seal and its own folder', () => {
    for (const file of wireSources) {
      for (const spec of specifiers(readFileSync(file, 'utf8'))) {
        if (spec === '@trick-or-trust/seal') continue;
        if (spec.startsWith('./')) {
          const target = resolve(WIRE_DIR, spec.replace(/\.js$/, ''));
          expect(target.startsWith(WIRE_DIR.replace(/[\\/]$/, '') + sep), `${file} imports ${spec}`).toBe(true);
          continue;
        }
        expect.fail(`${file} imports ${spec}`);
      }
    }
  });
});

describe('architecture: seal independence (Requirement 22.3)', () => {
  const FORBIDDEN = ['@trick-or-trust/guard', '@trick-or-trust/relay'];
  const sealSources = existsSync(SEAL_SRC) ? listTs(SEAL_SRC) : [];

  it('scans a non-empty set of seal sources', () => {
    expect(sealSources.length).toBeGreaterThan(10);
  });

  it('seal sources import neither the guard nor the relay', () => {
    for (const file of sealSources) {
      for (const spec of specifiers(readFileSync(file, 'utf8'))) {
        for (const name of FORBIDDEN) {
          expect(spec === name || spec.startsWith(`${name}/`), `${file} imports ${spec}`).toBe(false);
        }
      }
    }
  });

  it('seal package.json declares neither the guard nor the relay', () => {
    const pkg = JSON.parse(readFileSync(SEAL_PKG, 'utf8')) as Record<string, unknown>;
    const names = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap(
      (key) => Object.keys((pkg[key] as Record<string, string> | undefined) ?? {}),
    );
    for (const name of FORBIDDEN) expect(names).not.toContain(name);
  });
});
