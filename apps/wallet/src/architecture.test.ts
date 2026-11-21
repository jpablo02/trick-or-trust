import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

const toPosix = (p: string): string => p.split(sep).join('/');

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });

/** Removes block and line comments so prose never trips a rule. Strings are kept. */
const stripComments = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

interface Source {
  /** Path relative to src, with forward slashes. */
  file: string;
  text: string;
}

const isCode = (file: string): boolean => /\.(ts|tsx)$/.test(file) && !file.endsWith('.d.ts');
const isTest = (file: string): boolean => /\.test\.(ts|tsx)$/.test(file);

const load = (abs: string, base: string): Source => ({
  file: toPosix(relative(base, abs)),
  text: stripComments(readFileSync(abs, 'utf8')),
});

// Production sources: no tests, no src/testing or src/e2e support code.
const production: Source[] = walk(SRC)
  .filter((abs) => isCode(abs) && !isTest(abs))
  .map((abs) => load(abs, SRC))
  .filter((s) => !s.file.startsWith('testing/') && !s.file.startsWith('e2e/'));

// Every wallet source, tests included (for rules that tests must obey too).
const everything: Source[] = walk(SRC)
  .filter(isCode)
  .map((abs) => load(abs, SRC));

const moduleSpecifiers = (text: string): string[] => {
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

/** Files that match `re`, excluding the files that are allowed to. */
const offenders = (sources: Source[], re: RegExp, allowed: (file: string) => boolean): string[] =>
  sources.filter((s) => !allowed(s.file) && re.test(s.text)).map((s) => s.file);

const isKeyStore = (file: string): boolean => file.startsWith('store/');

describe('architecture: scan sanity', () => {
  it('scans at least one production source', () => {
    expect(production.length).toBeGreaterThan(0);
  });
});

describe('architecture: credential logic only through the Seal (Requirements 4.3, 4.4)', () => {
  const CREDENTIAL_LIBS = /^(@sd-jwt\/|@sphereon\/|@credo-ts\/|@openwallet-foundation\/|did-jwt|jsonwebtoken|jws$|node-forge|tweetnacl|@noble\/)/;

  it('imports no credential, OID4VC or crypto library directly', () => {
    for (const { file, text } of production) {
      for (const spec of moduleSpecifiers(text)) {
        expect(CREDENTIAL_LIBS.test(spec), `${file} imports ${spec}`).toBe(false);
      }
    }
  });

  it('imports `jose` only for base64url', () => {
    for (const { file, text } of production) {
      for (const m of text.matchAll(/import\s*(?:type\s*)?([^'";]*?)\s*from\s*['"]jose(?:\/[^'"]*)?['"]/g)) {
        const clause = (m[1] as string).trim();
        const names = clause
          .replace(/^\{|\}$/g, '')
          .split(',')
          .map((n) => n.trim())
          .filter(Boolean);
        expect(clause.startsWith('{'), `${file} must use named imports from jose`).toBe(true);
        expect(names, `${file} imports from jose`).toEqual(['base64url']);
      }
      expect(text, `${file} side-effect or dynamic jose import`).not.toMatch(/import\s*\(\s*['"]jose|require\(\s*['"]jose|import\s+['"]jose/);
    }
  });

  it('uses no jose signing API', () => {
    expect(offenders(everything.filter((s) => !isTest(s.file)), /\b(SignJWT|CompactSign|FlattenedSign|GeneralSign)\b/, () => false)).toEqual([]);
  });

  it('reaches the Seal only through the package entry point', () => {
    for (const { file, text } of everything) {
      for (const spec of moduleSpecifiers(text)) {
        if (/trick-or-trust\/seal/.test(spec) || /(^|\/)packages\/seal(\/|$)/.test(spec)) {
          expect(spec, `${file} imports ${spec}`).toBe('@trick-or-trust/seal');
        }
      }
    }
  });

  it('never constructs a PrivateJwk', () => {
    const construct = /\bas\s+PrivateJwk\b|<\s*PrivateJwk\s*>\s*[({]|:\s*PrivateJwk\s*=|\bsatisfies\s+PrivateJwk\b/;
    expect(offenders(production, construct, () => false)).toEqual([]);
  });
});

describe('architecture: single owners of sensitive primitives (Requirements 3.3, 4.3)', () => {
  it('only signer.ts references subtle.sign', () => {
    const re = /\bsubtle\s*\)?\s*\??\.\s*sign\b|\{\s*[^}]*\bsign\b[^}]*\}\s*=\s*[\w.]*subtle\b|Pick<\s*SubtleCrypto\s*,\s*['"]sign['"]/;
    expect(offenders(production, re, (f) => f === 'signer.ts')).toEqual([]);
  });

  it('only key-protection.ts references wrapKey, unwrapKey and generateKey', () => {
    expect(offenders(production, /\b(wrapKey|unwrapKey|generateKey)\b/, (f) => f === 'key-protection.ts')).toEqual([]);
  });

  it('only hosts.ts calls fetch', () => {
    // `deps.fetch(...)` is an injected port and is allowed; the global is not.
    const re = /(?<![.\w$])fetch\s*\(|\b(globalThis|window|self)\s*\.\s*fetch\b/;
    expect(offenders(production, re, (f) => f === 'hosts.ts')).toEqual([]);
  });

  it('only the Key_Store touches IndexedDB', () => {
    // A capability probe (`typeof globalThis.indexedDB`) is allowed anywhere; opening or using a database is not.
    const re = /\bindexedDB\s*\.\s*(open|deleteDatabase|databases|cmp)\b|\b(IDBFactory|IDBDatabase|IDBTransaction|IDBObjectStore|IDBKeyRange|openDB|deleteDB)\b/;
    expect(offenders(production, re, isKeyStore)).toEqual([]);
    for (const { file, text } of production) {
      if (isKeyStore(file)) continue;
      for (const spec of moduleSpecifiers(text)) {
        expect(spec === 'idb' || spec.startsWith('idb/'), `${file} imports ${spec}`).toBe(false);
      }
    }
  });
});

describe('architecture: Relay flows and Guard package (Requirements 17.1, 17.2, 18.4)', () => {
  const RELAY_FLOWS = ['flows/relay.ts', 'flows/bind-agent.ts'];

  it('scans both Relay flow sources', () => {
    for (const f of RELAY_FLOWS) expect(production.map((s) => s.file)).toContain(f);
  });

  it('the Relay flows use only the injected fetch', () => {
    const globalFetch = /(?<![.\w$])fetch\s*\(|\b(globalThis|window|self)\s*\.\s*fetch\b|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|\bsendBeacon\b/;
    for (const { file, text } of production) {
      if (!RELAY_FLOWS.includes(file)) continue;
      expect(globalFetch.test(text), `${file} reaches the network without the injected fetch`).toBe(false);
      for (const spec of moduleSpecifiers(text)) {
        expect(/^(node:)?(http|https|net|tls|dgram|undici)$|^(axios|got|node-fetch|ky|ofetch)(\/|$)/.test(spec), `${file} imports ${spec}`).toBe(false);
      }
    }
  });

  it('the Wallet imports only @trick-or-trust/guard/wire from the Guard package', () => {
    let wireImports = 0;
    for (const { file, text } of everything) {
      for (const spec of moduleSpecifiers(text)) {
        const isGuard = /^@trick-or-trust\/guard(\/|$)/.test(spec) || /(^|\/)packages\/guard(\/|$)/.test(spec);
        if (!isGuard) continue;
        expect(spec, `${file} imports ${spec}`).toBe('@trick-or-trust/guard/wire');
        wireImports += 1;
      }
    }
    expect(wireImports).toBeGreaterThan(0);
  });

  it('production code never imports the Relay app', () => {
    for (const { file, text } of production) {
      for (const spec of moduleSpecifiers(text)) {
        expect(/@trick-or-trust\/relay|(^|\/)apps\/relay(\/|$)/.test(spec), `${file} imports ${spec}`).toBe(false);
      }
    }
  });
});

describe('architecture: package boundaries (Requirement 18.5)', () => {
  it('production code never imports apps/registry', () => {
    for (const { file, text } of production) {
      for (const spec of moduleSpecifiers(text)) {
        expect(
          /@registry-test|@trick-or-trust\/registry|(^|\/)apps\/registry(\/|$)/.test(spec),
          `${file} imports ${spec}`,
        ).toBe(false);
      }
    }
  });

  it('nothing in packages/seal imports the Wallet', () => {
    const sealSrc = join(REPO_ROOT, 'packages', 'seal', 'src');
    const sealFiles = walk(sealSrc).filter(isCode);
    expect(sealFiles.length).toBeGreaterThan(0);
    for (const abs of sealFiles) {
      const { file, text } = load(abs, sealSrc);
      for (const spec of moduleSpecifiers(text)) {
        expect(
          /@trick-or-trust\/wallet|(^|\/)apps\/wallet(\/|$)/.test(spec),
          `packages/seal/src/${file} imports ${spec}`,
        ).toBe(false);
      }
    }
  });
});
