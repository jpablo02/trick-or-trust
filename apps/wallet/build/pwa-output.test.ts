/**
 * Tests for the built PWA output (Requirements 3.4, 3.5, 15.1, 15.6).
 * Builds the Wallet once into a temp outDir with a test Registry origin and demo host,
 * then reads the emitted files. No network access.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_SEPOLIA_EXPLORER_ORIGIN } from '../src/hosts.js';

const REGISTRY = 'https://registry.example.test';
const DEMO_HOST = 'https://clinic.example.test';

/**
 * Origins that may appear as plain text in third-party library code. They are namespace
 * identifiers or documentation links inside strings/comments, never fetched at runtime
 * (the CSP `default-src 'none'` and `connect-src` would block them anyway). Anything else fails.
 * - w3.org: XML/SVG/XHTML namespace URIs used by React DOM (createElementNS).
 * - react.dev / reactjs.org: error decoder links in React's production error messages.
 * - json-schema.org: `$schema` identifier strings emitted by a bundled schema library (never fetched).
 * - bugs.webkit.org: a bug-tracker link in a library comment/string.
 * - github.com / developer.mozilla.org: reference links in library comments and messages.
 * Each entry is matched against the exact host so lookalike hosts are not allowed.
 * The generated service worker files (sw.js, workbox-*.js) are Google Workbox code full of
 * documentation links in license headers and comments, so they are checked after stripping
 * comments, and there the allow-list is empty.
 */
const ALLOWED_TEXT_HOSTS = new Set([
  'www.w3.org',
  'react.dev',
  'reactjs.org',
  'json-schema.org',
  'bugs.webkit.org',
  'github.com',
  'developer.mozilla.org',
  'registry.example.test',
  // The explorer the Wallet reads the agent's pocket from (built in, listed in connect-src), and the transaction
  // page the "view tx" link opens in a new tab.
  'base-sepolia.blockscout.com',
  'sepolia.basescan.org',
  'clinic.example.test',
]);

let outDir = '';
let dist: (name: string) => string;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

/** Removes block comments and line comments (a `//` right after `:` is part of a URL and is kept). */
function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

const isWorkerFile = (file: string) => /(^|[\\/])(sw|workbox-[^\\/]*)\.js$/.test(file);

function pngSize(file: string): { w: number; h: number } {
  const buf = readFileSync(file);
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

beforeAll(() => {
  outDir = mkdtempSync(join(tmpdir(), 'wallet-pwa-'));
  dist = (name) => join(outDir, name);
  execFileSync('pnpm', ['exec', 'vite', 'build', '--outDir', outDir, '--emptyOutDir'], {
    cwd: join(import.meta.dirname, '..'),
    env: { ...process.env, VITE_REGISTRY_ORIGIN: REGISTRY, VITE_DEMO_HOSTS: DEMO_HOST },
    shell: process.platform === 'win32',
    stdio: 'pipe',
  });
}, 170_000);

afterAll(() => {
  if (outDir !== '') rmSync(outDir, { recursive: true, force: true });
});

describe('PWA manifest', () => {
  const manifest = () => JSON.parse(readFileSync(dist('manifest.webmanifest'), 'utf8'));

  it('has valid names and standalone display', () => {
    const m = manifest();
    expect(m.name.length).toBeGreaterThanOrEqual(1);
    expect(m.name.length).toBeLessThanOrEqual(45);
    expect(m.short_name.length).toBeGreaterThanOrEqual(1);
    expect(m.short_name.length).toBeLessThanOrEqual(12);
    expect(m.display).toBe('standalone');
  });

  it('lists 192 and 512 icons plus a maskable one, and the files exist with those sizes', () => {
    const icons = manifest().icons as { src: string; sizes: string; purpose?: string }[];
    expect(icons.some((i) => i.sizes === '192x192')).toBe(true);
    expect(icons.some((i) => i.sizes === '512x512' && (i.purpose ?? 'any').includes('any'))).toBe(true);
    expect(icons.some((i) => i.purpose?.includes('maskable'))).toBe(true);
    for (const icon of icons) {
      const [w, h] = icon.sizes.split('x').map(Number);
      expect(pngSize(dist(icon.src))).toEqual({ w, h });
    }
  });
});

describe('service worker push script', () => {
  it('imports push-sw.js and ships the file', () => {
    expect(readFileSync(dist('sw.js'), 'utf8')).toMatch(/importScripts\([^)]*push-sw\.js/);
    expect(statSync(dist('push-sw.js')).isFile()).toBe(true);
  });
});

describe('Content-Security-Policy in index.html', () => {
  const csp = () => {
    const html = readFileSync(dist('index.html'), 'utf8');
    const m = /<meta[^>]*http-equiv="Content-Security-Policy"[^>]*content="([^"]*)"/.exec(html);
    expect(m).not.toBeNull();
    // Vite HTML-escapes attribute values.
    return m![1]!.replaceAll('&#39;', "'").replaceAll('&amp;', '&');
  };
  const directive = (name: string) =>
    csp()
      .split(';')
      .map((d) => d.trim().split(/\s+/))
      .find(([n]) => n === name)
      ?.slice(1);

  it('limits scripts to the Wallet origin, without unsafe-eval or unsafe-inline', () => {
    expect(directive('script-src')).toEqual(["'self'"]);
    expect(csp()).not.toContain('unsafe-eval');
    expect(csp()).not.toContain('unsafe-inline');
  });

  it('limits connect-src to the Wallet, the built-in explorer, the Registry and the demo hosts', () => {
    expect(directive('connect-src')).toEqual(["'self'", BASE_SEPOLIA_EXPLORER_ORIGIN, REGISTRY, DEMO_HOST]);
  });

  it('serves every other asset type from the Wallet origin only', () => {
    expect(directive('default-src')).toEqual(["'none'"]);
    for (const d of ['img-src', 'style-src', 'font-src', 'manifest-src', 'worker-src']) {
      expect(directive(d)).toEqual(["'self'"]);
    }
  });
});

describe('no foreign origins in the built output', () => {
  it('references only allowed origins in html, js, css and the manifest', () => {
    const files = walk(outDir).filter((f) => /\.(html|js|css|webmanifest)$/.test(f));
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const file of files) {
      const worker = isWorkerFile(file);
      const raw = readFileSync(file, 'utf8');
      const text = worker ? stripComments(raw) : raw;
      for (const m of text.matchAll(/(?:https?|wss?):\/\/([a-z0-9.-]+)/gi)) {
        const host = m[1]!.toLowerCase();
        // Workbox keeps one "Learn more at https://bit.ly/wb-precache" text in a console.warn
        // message; it is a string, never fetched. It is the only exception for worker files.
        const allowed = worker ? host === 'bit.ly' : ALLOWED_TEXT_HOSTS.has(host);
        if (!allowed) offenders.push(`${relative(outDir, file)}: ${m[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('has no external src/href in index.html', () => {
    const html = readFileSync(dist('index.html'), 'utf8');
    expect(html).not.toMatch(/(?:src|href)=["'](?:https?:)?\/\//i);
  });
});

describe('service worker', () => {
  it('has no runtime cache route and no foreign host', () => {
    const sw = readFileSync(dist('sw.js'), 'utf8');
    expect(sw).not.toMatch(/registerRoute\(\s*(?!new\s+\w+\.NavigationRoute)/);
    expect(stripComments(sw)).not.toMatch(/https?:\/\//);
    expect(sw).not.toContain(REGISTRY);
    expect(sw).not.toContain(DEMO_HOST);
  });
});
