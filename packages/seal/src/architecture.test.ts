import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Architecture smoke tests. Requirements 1.2-1.6, 9.14.
// Node fs is used here only; this file is a test and is excluded from the scan.

const srcDir = dirname(fileURLToPath(import.meta.url));
const pkgDir = join(srcDir, '..');

const stripComments = (code: string): string =>
  code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');

const sources = readdirSync(srcDir)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .map((f) => ({ name: f, code: stripComments(readFileSync(join(srcDir, f), 'utf8')) }));

const importSpecifiers = (code: string): string[] =>
  [...code.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)['"]([^'"]+)['"]/g)].map(
    (m) => m[1] as string,
  );

const external = (name: string): string[] =>
  importSpecifiers(sources.find((s) => s.name === name)?.code ?? '').filter((s) => !s.startsWith('.'));

const FORBIDDEN_PACKAGES =
  /^(?:node:)?(?:fs|fs\/promises|http|https|http2|net|tls|dgram|dns|child_process|worker_threads|cluster|axios|node-fetch|undici|got|ws|express|hono|react|react-dom|vite|preact|vue|svelte|openai|@anthropic-ai\/.*|@aws-sdk\/.*|langchain|@langchain\/.*|ai|@simplewebauthn\/.*|@sphereon\/.*)(?:\/.*)?$/;

describe('architecture', () => {
  it('finds source files to scan', () => {
    expect(sources.length).toBeGreaterThan(10);
    expect(sources.some((s) => s.name === 'index.ts')).toBe(true);
  });

  it('declares no network, UI or LLM dependencies', () => {
    const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(deps.filter((d) => FORBIDDEN_PACKAGES.test(d))).toEqual([]);
    expect(Object.keys(pkg.dependencies ?? {}).sort()).toEqual(['@sd-jwt/sd-jwt-vc', '@sd-jwt/types', 'jose']);
  });

  it('imports no network, UI, fs or LLM modules in src', () => {
    const offenders = sources.flatMap((s) =>
      importSpecifiers(s.code)
        .filter((spec) => !spec.startsWith('.') && FORBIDDEN_PACKAGES.test(spec))
        .map((spec) => `${s.name}: ${spec}`),
    );
    expect(offenders).toEqual([]);
  });

  it('only uses allowed external modules in src', () => {
    const allowed = (spec: string): boolean => spec === 'jose' || spec.startsWith('@sd-jwt/');
    const offenders = sources.flatMap((s) =>
      external(s.name)
        .filter((spec) => !allowed(spec))
        .map((spec) => `${s.name}: ${spec}`),
    );
    expect(offenders).toEqual([]);
  });

  it('has no fetch, Date.now, argument-less new Date() or Math.random in src', () => {
    const patterns: [string, RegExp][] = [
      ['fetch(', /\bfetch\s*\(/],
      ['XMLHttpRequest', /\bXMLHttpRequest\b/],
      ['WebSocket', /\bWebSocket\b/],
      ['Date.now', /\bDate\s*\.\s*now\b/],
      ['new Date()', /\bnew\s+Date\s*\(\s*\)/],
      ['Math.random', /\bMath\s*\.\s*random\b/],
      ['document/window', /\b(?:document|window)\s*\./],
    ];
    const offenders = sources.flatMap((s) =>
      patterns.filter(([, re]) => re.test(s.code)).map(([label]) => `${s.name}: ${label}`),
    );
    expect(offenders).toEqual([]);
  });

  it('only sdjwt.ts imports @sd-jwt/*, and it does import it', () => {
    const importers = sources
      .filter((s) => importSpecifiers(s.code).some((spec) => spec.startsWith('@sd-jwt/')))
      .map((s) => s.name);
    expect(importers).toEqual(['sdjwt.ts']);
  });

  it('only jws.ts uses jose signing and verification APIs', () => {
    const signingApi = /\b(CompactSign|compactVerify|SignJWT|jwtVerify|FlattenedSign|GeneralSign|flattenedVerify|generalVerify|importJWK|importPKCS8|importSPKI|generateKeyPair|exportJWK)\b/;
    const users = sources.filter((s) => signingApi.test(s.code)).map((s) => s.name);
    expect(users).toEqual(['jws.ts']);
    expect(external('jws.ts')).toContain('jose');
    // Other files may only use jose's base64url helper.
    for (const s of sources.filter((x) => x.name !== 'jws.ts')) {
      const imported = [...s.code.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]jose['"]/g)]
        .flatMap((m) => (m[1] as string).split(','))
        .map((n) => n.trim())
        .filter(Boolean);
      expect(imported.filter((n) => n !== 'base64url'), s.name).toEqual([]);
    }
  });

  const nodeOnlyOffenders = (files: { name: string; code: string }[]): string[] => [
    ...files.flatMap((s) =>
      importSpecifiers(s.code)
        .filter((spec) => spec.startsWith('node:'))
        .map((spec) => `${s.name}: imports ${spec}`),
    ),
    ...files.filter((s) => /\bBuffer\b/.test(s.code)).map((s) => `${s.name}: uses Buffer`),
  ];

  it('uses no node:* import and no Buffer in any non-test source', () => {
    expect(nodeOnlyOffenders(sources)).toEqual([]);
  });

  it('catches a synthetic node:crypto import and a Buffer use, naming the file', () => {
    const fake = [
      { name: 'fake-import.ts', code: stripComments("import { randomBytes } from 'node:crypto';") },
      { name: 'fake-buffer.ts', code: stripComments("const x = Buffer.from('a', 'base64url');") },
      { name: 'clean.ts', code: stripComments("import { base64url } from 'jose';") },
    ];
    expect(nodeOnlyOffenders(fake)).toEqual([
      'fake-import.ts: imports node:crypto',
      'fake-buffer.ts: uses Buffer',
    ]);
  });

  it('implements no custom crypto primitives', () => {
    const custom = /\b(createCipheriv|createDecipheriv|createHmac|createSign|createVerify|pbkdf2|scrypt|hkdf)\b/;
    expect(sources.filter((s) => custom.test(s.code)).map((s) => s.name)).toEqual([]);
  });

  it('touches subtle and getRandomValues only in platform.ts', () => {
    const platformApi = /(\bsubtle\b|\bgetRandomValues\b)/;
    const offenders = sources
      .filter((s) => s.name !== 'platform.ts' && platformApi.test(s.code))
      .map((s) => s.name);
    expect(offenders).toEqual([]);
  });

  it('index.ts exports no internal modules', () => {
    const code = sources.find((s) => s.name === 'index.ts')?.code ?? '';
    const internal = ['jws', 'sdjwt', 'guard', 'validate', 'precedence', 'reasons', 'platform'];
    const exported = [...code.matchAll(/export\s+(?:type\s+)?(?:\{[^}]*\}|\*(?:\s+as\s+\w+)?)\s+from\s+['"]\.\/([\w-]+)\.js['"]/g)].map(
      (m) => m[1] as string,
    );
    expect(exported.filter((m) => internal.includes(m))).toEqual([]);
    expect(exported.length).toBeGreaterThan(0);
    expect(/export\s+\*/.test(code)).toBe(false);
    for (const name of ['signJws', 'verifyJws', 'issueCredential', 'verifyToken', 'presentCredential', 'guard', 'fail', 'firstFailure', 'isWithinSizeLimit']) {
      expect(new RegExp(`\\b${name}\\b`).test(code), name).toBe(false);
    }
  });

  it('exports the gatekeeper additions from index.ts and keeps those modules pure', () => {
    const index = sources.find((s) => s.name === 'index.ts')?.code ?? '';
    for (const name of [
      'signRevocationList',
      'verifyRevocationList',
      'acceptRevocationList',
      'buildGatekeeperPurpose',
      'parseGatekeeperPurpose',
      'verifyChainParts',
    ]) {
      expect(new RegExp(`\\b${name}\\b`).test(index), name).toBe(true);
    }
    for (const file of ['revocation-signed.ts', 'purpose-v2.ts', 'chain.ts']) {
      const s = sources.find((x) => x.name === file);
      expect(s, file).toBeDefined();
      expect(nodeOnlyOffenders(s ? [s] : []), file).toEqual([]);
    }
  });

  it('declares no type from types.ts anywhere else', () => {
    const typesCode = sources.find((s) => s.name === 'types.ts')?.code ?? '';
    const names = [...typesCode.matchAll(/^export\s+(?:type|interface|class|enum|const)\s+(\w+)/gm)].map(
      (m) => m[1] as string,
    );
    expect(names.length).toBeGreaterThan(10);
    const offenders = sources
      .filter((s) => s.name !== 'types.ts')
      .flatMap((s) =>
        names
          .filter((n) => new RegExp(`\\b(?:type|interface|class|enum|const)\\s+${n}\\b`).test(s.code))
          .map((n) => `${s.name}: ${n}`),
      );
    expect(offenders).toEqual([]);
  });

  it('ships a README', () => {
    expect(existsSync(join(pkgDir, 'README.md'))).toBe(true);
    expect(readFileSync(join(pkgDir, 'README.md'), 'utf8').trim().length).toBeGreaterThan(0);
  });
});
