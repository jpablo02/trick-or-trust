import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Requirements 20.10, 22.2, 22.3, 22.4, 22.5, 22.8, 22.9 and the repository rules
// (.kiro committed, no secrets, no npx).

const SRC = fileURLToPath(new URL('.', import.meta.url));
const GUARD = resolve(SRC, '..');
const ROOT = resolve(GUARD, '..', '..');
const SEAL = join(ROOT, 'packages', 'seal');
const RELAY = join(ROOT, 'apps', 'relay');
const MAX_FUNCTION_LINES = 50;

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git']);

const walk = (dir: string, accept: (name: string) => boolean): string[] =>
  existsSync(dir)
    ? readdirSync(dir).flatMap((name) => {
        if (SKIP_DIRS.has(name)) return [];
        const full = join(dir, name);
        if (statSync(full).isDirectory()) return walk(full, accept);
        return accept(name) ? [full] : [];
      })
    : [];

/** Files git would commit (tracked plus untracked and not ignored), as absolute paths. No shell is used. */
const gitFiles = (cwd: string): string[] =>
  execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd, encoding: 'utf8' })
    .split('\0')
    .filter((f) => f !== '')
    .map((f) => join(cwd, f))
    .filter((f) => existsSync(f));

const isEnvFile = (name: string): boolean =>
  name === '.env' || (name.startsWith('.env.') && name !== '.env.example') || name.endsWith('.pem');

const envViolations = (files: string[], root: string): string[] =>
  files.filter((f) => isEnvFile(basename(f))).map((f) => relative(root, f).split('\\').join('/'));

const read = (file: string): string => readFileSync(file, 'utf8');
const rel = (file: string): string => relative(ROOT, file).split('\\').join('/');
const isTest = (name: string): boolean => name.endsWith('.test.ts');
const prodTs = (dir: string): string[] => walk(dir, (n) => n.endsWith('.ts') && !isTest(n));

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

const NODE_BUILTINS = new Set([
  'assert', 'buffer', 'child_process', 'cluster', 'crypto', 'dgram', 'dns', 'events', 'fs', 'http',
  'http2', 'https', 'net', 'os', 'path', 'perf_hooks', 'process', 'querystring', 'readline',
  'stream', 'string_decoder', 'timers', 'tls', 'tty', 'url', 'util', 'vm', 'worker_threads', 'zlib',
]);
const isNodeSpecifier = (spec: string): boolean =>
  spec.startsWith('node:') || NODE_BUILTINS.has(spec.split('/')[0] as string);

/** Replaces comments, string and template contents with spaces; newlines are kept. */
export function blank(text: string): string {
  let out = '';
  let i = 0;
  const pad = (s: string): string => s.replace(/[^\n]/g, ' ');
  while (i < text.length) {
    const c = text[i] as string;
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      out += pad(text.slice(i, stop));
      i = stop;
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += pad(text.slice(i, stop));
      i = stop;
    } else if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      out += c + pad(text.slice(i + 1, j)) + c;
      i = j + 1;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

const matchClose = (s: string, open: number, o: string, c: string): number => {
  let depth = 0;
  for (let i = open; i < s.length; i += 1) {
    if (s[i] === o) depth += 1;
    else if (s[i] === c && (depth -= 1) === 0) return i;
  }
  return -1;
};

/** Index of the `{` that opens a function body, starting after the parameter list. */
const bodyOpen = (s: string, from: number): number => {
  let i = from;
  while (i < s.length) {
    if (s[i] === '{') {
      const before = s.slice(0, i).trimEnd().slice(-1);
      if (!':|&<,('.includes(before)) return i; // not a type literal
      const close = matchClose(s, i, '{', '}');
      if (close === -1) return -1;
      i = close + 1;
    } else if (s[i] === ';' || (s[i] === '=' && s[i + 1] !== '>')) return -1;
    else i += 1;
  }
  return -1;
};

const lineOf = (s: string, index: number): number => s.slice(0, index).split('\n').length;

export interface FnSize { start: number; lines: number; label: string }

/** Finds `function` declarations/expressions, arrow functions with a block body, and methods. */
export function functionSizes(source: string): FnSize[] {
  const s = blank(source);
  const sizes: FnSize[] = [];
  const add = (nameAt: number, paramsOpen: number, label: string): void => {
    const paramsClose = matchClose(s, paramsOpen, '(', ')');
    if (paramsClose === -1) return;
    const open = bodyOpen(s, paramsClose + 1);
    if (open === -1) return;
    const close = matchClose(s, open, '{', '}');
    if (close === -1) return;
    const start = lineOf(s, nameAt);
    sizes.push({ start, lines: lineOf(s, close) - start + 1, label });
  };
  for (const m of s.matchAll(/\bfunction\b\s*\*?\s*([A-Za-z_$][\w$]*)?\s*(?:<[^(]*>)?\s*\(/g)) {
    add(m.index, m.index + m[0].length - 1, m[1] ?? '<anonymous>');
  }
  for (const m of s.matchAll(/(?:^|[\s,(=:])(?:async\s+)?(\([^()]*(?:\([^()]*\)[^()]*)*\))\s*(?::[^=;{]*)?=>\s*\{/gm)) {
    const paramsOpen = m.index + m[0].indexOf(m[1] as string);
    add(paramsOpen, paramsOpen, '<arrow>');
  }
  for (const m of s.matchAll(/(?:^|\n)[ \t]+(?:(?:public|private|protected|static|async|readonly|override|get|set)\s+)*([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (['if', 'for', 'while', 'switch', 'catch', 'return', 'function'].includes(m[1] as string)) continue;
    add(m.index + 1, m.index + m[0].length - 1, m[1] as string);
  }
  return sizes;
}

const readJson = (file: string): Record<string, unknown> => JSON.parse(read(file)) as Record<string, unknown>;
const depNames = (pkg: Record<string, unknown>, keys: string[]): string[] =>
  keys.flatMap((k) => Object.keys((pkg[k] as Record<string, string> | undefined) ?? {}));

describe('architecture: functionSizes helper', () => {
  it('measures declarations, arrows and methods', () => {
    const src = [
      'export function a(x: number): { y: number } {',
      '  // } comment',
      "  const s = '}';",
      '  return { y: x };',
      '}',
      'const b = (x: number): number => {',
      '  return x;',
      '};',
      'class K {',
      '  async m(a: string): Promise<void> {',
      '    await a;',
      '  }',
      '}',
    ].join('\n');
    const sizes = functionSizes(src);
    expect(sizes.map((f) => [f.label, f.lines])).toEqual(
      expect.arrayContaining([['a', 5], ['<arrow>', 3], ['m', 3]]),
    );
  });
});

describe('architecture: core/ and policy/ are pure (Requirement 22.4)', () => {
  const pure = [...prodTs(join(SRC, 'core')), ...prodTs(join(SRC, 'policy'))];

  it('scans a non-empty set of sources', () => {
    expect(pure.length).toBeGreaterThanOrEqual(10);
  });

  it('imports no node:* module', () => {
    for (const file of pure) {
      for (const spec of specifiers(read(file))) {
        expect(isNodeSpecifier(spec), `${rel(file)} imports ${spec}`).toBe(false);
      }
    }
  });

  it('does not read Date, process or fetch', () => {
    for (const file of pure) {
      const code = blank(read(file));
      for (const re of [/\bDate\b/, /\bprocess\b/, /\bfetch\b/, /\bglobalThis\b/, /\bsetTimeout\b/, /\bperformance\b/]) {
        expect(re.test(code), `${rel(file)} uses ${re}`).toBe(false);
      }
    }
  });

  it('keeps every function in core/ at or below 50 lines', () => {
    for (const file of prodTs(join(SRC, 'core'))) {
      for (const fn of functionSizes(read(file))) {
        expect(fn.lines, `${rel(file)}:${fn.start} ${fn.label}`).toBeLessThanOrEqual(MAX_FUNCTION_LINES);
      }
    }
  });
});

/** Number of top-level arguments of each `readAgentIdentity(...)` call (not declarations or imports) in `source`. */
export function readAgentIdentityArities(source: string): number[] {
  const s = blank(source);
  const arities: number[] = [];
  for (const m of s.matchAll(/\breadAgentIdentity\s*\(/g)) {
    const before = s.slice(0, m.index).trimEnd();
    if (/\b(function|async function)$/.test(before)) continue; // the declaration
    const open = m.index + m[0].length - 1;
    const close = matchClose(s, open, '(', ')');
    if (close === -1) continue;
    const inner = s.slice(open + 1, close);
    let depth = 0;
    let args = inner.trim() === '' ? 0 : 1;
    for (const ch of inner) {
      if ('([{'.includes(ch)) depth += 1;
      else if (')]}'.includes(ch)) depth -= 1;
      else if (ch === ',' && depth === 0) args += 1;
    }
    if (inner.trimEnd().endsWith(',')) args -= 1; // trailing comma
    arities.push(args);
  }
  return arities;
}

describe('architecture: every key read passes a Dpapi (guard-retry-key-bind-fixes, Requirements 2.5, 2.6)', () => {
  // `readAgentIdentity(fs, dir)` without a Dpapi cannot read a protected (v2) key. The only allowed
  // two-argument call is the v1 path in agent-cli/init.ts, which runs after a v2 file has returned.
  const ALLOWED_TWO_ARGS: Readonly<Record<string, number>> = { 'agent-cli/init.ts': 1 };

  it('counts arguments of calls only', () => {
    expect(readAgentIdentityArities('await readAgentIdentity(fs, dir);')).toEqual([2]);
    expect(readAgentIdentityArities('await readAgentIdentity(fs, join(a, b), resolve(x, y));')).toEqual([3]);
    expect(readAgentIdentityArities('await readAgentIdentity(\n  fs,\n  dir,\n  d,\n);')).toEqual([3]);
    expect(readAgentIdentityArities('export async function readAgentIdentity(fs: Fs, d: string) {}')).toEqual([]);
    expect(readAgentIdentityArities('// readAgentIdentity(fs, dir)\nconst s = "readAgentIdentity(a)";')).toEqual([]);
  });

  it('no non-test guard source calls readAgentIdentity with fewer than three arguments, except the allow-listed one', () => {
    const files = prodTs(SRC).filter((f) => !f.includes(`${sep}testing${sep}`));
    const found: Record<string, number> = {};
    for (const file of files) {
      const name = relative(SRC, file).split('\\').join('/');
      if (name === 'keystore.ts') continue;
      const short = readAgentIdentityArities(read(file)).filter((n) => n < 3).length;
      if (short > 0) found[name] = short;
    }
    expect(found).toEqual(ALLOWED_TWO_ARGS);
  });

  it('the allow-listed init.ts call carries its explanatory comment', () => {
    const text = read(join(SRC, 'agent-cli', 'init.ts'));
    expect(text).toMatch(/v1 path only[^\n]*\n\s*const identity = await readAgentIdentity\(fs, dir\);/);
  });
});

describe('architecture: no LLM on the verification path (Requirement 22.5)', () => {
  const LLM = /^(openai|@anthropic-ai\/|@google\/(generative-ai|genai)|@google-cloud\/vertexai|@aws-sdk\/client-bedrock|@mistralai\/|cohere-ai|ollama|langchain|@langchain\/|ai$|@ai-sdk\/|groq-sdk|replicate|@huggingface\/)/;

  it('guard sources import no LLM client', () => {
    for (const file of prodTs(SRC)) {
      for (const spec of specifiers(read(file))) expect(LLM.test(spec), `${rel(file)} imports ${spec}`).toBe(false);
    }
  });

  it('guard package.json declares no LLM client', () => {
    const names = depNames(readJson(join(GUARD, 'package.json')), ['dependencies', 'devDependencies', 'optionalDependencies']);
    for (const name of names) expect(LLM.test(name), name).toBe(false);
  });
});

describe('repository: packages (Requirements 22.1, 22.2, 22.3, 22.8, 20.10)', () => {
  const pkgs = [
    ['@trick-or-trust/seal', SEAL],
    ['@trick-or-trust/guard', GUARD],
    ['@trick-or-trust/relay', RELAY],
  ] as const;

  it.each(pkgs)('%s has the expected name and test/typecheck scripts', (name, dir) => {
    const pkg = readJson(join(dir, 'package.json'));
    const scripts = pkg['scripts'] as Record<string, string>;
    expect(pkg['name']).toBe(name);
    expect(scripts['test']).toMatch(/^vitest\b.*--run|^vitest --run/);
    expect(scripts['typecheck']).toBe('tsc --noEmit');
  });

  it.each(pkgs)('%s uses Vitest and fast-check', (_name, dir) => {
    const names = depNames(readJson(join(dir, 'package.json')), ['dependencies', 'devDependencies']);
    expect(names).toContain('vitest');
    expect(names).toContain('fast-check');
  });

  it('guard and relay declare the seal as a dependency', () => {
    for (const dir of [GUARD, RELAY]) {
      expect(depNames(readJson(join(dir, 'package.json')), ['dependencies'])).toContain('@trick-or-trust/seal');
    }
  });

  it('the relay is a Hono service on Node 22 with a build script', () => {
    const pkg = readJson(join(RELAY, 'package.json'));
    expect(depNames(pkg, ['dependencies'])).toContain('hono');
    expect((pkg['engines'] as Record<string, string>)['node']).toMatch(/22/);
    expect((pkg['scripts'] as Record<string, string>)['build']).toBeTruthy();
  });

  it('guard compiles in strict mode (effective configuration)', () => {
    const tsconfig = read(join(GUARD, 'tsconfig.json'));
    const base = read(join(ROOT, 'tsconfig.base.json'));
    expect(tsconfig).toMatch(/"strict"\s*:\s*true/);
    expect(base).toMatch(/"strict"\s*:\s*true/);
    expect(tsconfig).not.toMatch(/"strict"\s*:\s*false/);
  });

  it('the seal declares and imports neither the guard nor the relay', () => {
    const FORBIDDEN = ['@trick-or-trust/guard', '@trick-or-trust/relay'];
    const names = depNames(readJson(join(SEAL, 'package.json')), [
      'dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies',
    ]);
    for (const f of FORBIDDEN) expect(names).not.toContain(f);
    const files = walk(join(SEAL, 'src'), (n) => n.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      for (const spec of specifiers(read(file))) {
        for (const f of FORBIDDEN) expect(spec === f || spec.startsWith(`${f}/`), `${rel(file)} imports ${spec}`).toBe(false);
      }
    }
  });
});

describe('repository: property test naming (Requirement 20.10)', () => {
  it('every test file that runs a fast-check property is named *.property.test.ts', () => {
    const files = walk(SRC, isTest);
    expect(files.length).toBeGreaterThan(50);
    for (const file of files) {
      if (!/\bfc\.(assert|property|asyncProperty)\b/.test(read(file))) continue;
      expect(file.endsWith('.property.test.ts'), `${rel(file)} runs fast-check`).toBe(true);
    }
  });
});

describe('repository: no npx (Requirement 22.9)', () => {
  const docs = [
    join(GUARD, 'README.md'),
    join(RELAY, 'README.md'),
    ...walk(join(ROOT, 'docs'), (n) => n.endsWith('.md')),
    ...walk(join(GUARD, 'agents'), () => true),
    ...walk(join(GUARD, 'hooks'), () => true),
  ];
  const manifests = [
    join(ROOT, 'package.json'), join(GUARD, 'package.json'), join(RELAY, 'package.json'), join(SEAL, 'package.json'),
  ];
  // A command use: `npx <arg>` at line start or after a prompt, shell operator, or inside a code span.
  const NPX_USE = /(^|[`$>&|;(]\s*|\s{2,})npx\s+[\w@./-]/m;

  it('scans the README files and docs', () => {
    expect(docs.length).toBeGreaterThanOrEqual(4);
  });

  it('uses no npx in any package script', () => {
    for (const file of manifests.filter(existsSync)) {
      const scripts = (readJson(file)['scripts'] ?? {}) as Record<string, string>;
      for (const [name, cmd] of Object.entries(scripts)) expect(/\bnpx\b/.test(cmd), `${rel(file)} script ${name}`).toBe(false);
    }
  });

  it('uses no npx command in READMEs, docs, agents or hooks', () => {
    for (const file of docs) expect(NPX_USE.test(read(file)), rel(file)).toBe(false);
  });
});

describe('repository: .kiro is committed and no secrets (project rules)', () => {
  it('.gitignore does not ignore .kiro', () => {
    const lines = read(join(ROOT, '.gitignore'))
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l !== '' && !l.startsWith('#') && !l.startsWith('!'));
    for (const line of lines) {
      const pattern = line.replace(/^\//, '').replace(/\/$/, '');
      const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`);
      expect(re.test('.kiro'), `.gitignore line "${line}" ignores .kiro`).toBe(false);
      expect(re.test('specs'), `.gitignore line "${line}" ignores .kiro/specs`).toBe(false);
    }
    expect(existsSync(join(ROOT, '.kiro', 'specs', 'guard', 'tasks.md'))).toBe(true);
  });

  it('commits no env file other than .env.example (checked against what git would commit)', () => {
    expect(envViolations(gitFiles(ROOT), ROOT)).toEqual([]);
  });

  it('still fails for a .env file that is unignored, and skips one that is ignored', () => {
    const repo = mkdtempSync(join(tmpdir(), 'ttt-env-'));
    try {
      const git = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
      git('init', '-q');
      mkdirSync(join(repo, 'apps', 'a'), { recursive: true });
      writeFileSync(join(repo, 'apps', 'a', '.env'), 'X=1\n');
      writeFileSync(join(repo, 'apps', 'a', '.env.example'), 'X=\n');
      expect(envViolations(gitFiles(repo), repo)).toEqual(['apps/a/.env']);
      git('add', 'apps/a/.env');
      writeFileSync(join(repo, '.gitignore'), '.env\n');
      expect(envViolations(gitFiles(repo), repo)).toEqual(['apps/a/.env']); // tracked stays a violation
      git('rm', '--cached', '-q', 'apps/a/.env');
      expect(envViolations(gitFiles(repo), repo)).toEqual([]); // ignored and untracked
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
  it('contains no secret-shaped values in guard, relay, docs or the guard spec', () => {
    const SECRETS: [string, RegExp][] = [
      ['Telegram bot token', /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/],
      ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
      ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
      ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
      ['API key', /\bsk-[A-Za-z0-9]{32,}\b/],
    ];
    const dirs = [GUARD, RELAY, join(ROOT, 'docs'), join(ROOT, '.kiro', 'specs', 'guard')];
    const inDirs = (f: string): boolean => dirs.some((d) => f.startsWith(d + sep));
    const files = gitFiles(ROOT).filter((f) => inDirs(f) && !isTest(basename(f)) && /\.(ts|md|json|env|txt|ya?ml)$/.test(basename(f)));
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) {
      const text = read(file);
      for (const [label, re] of SECRETS) expect(re.test(text), `${rel(file)} contains a ${label}`).toBe(false);
    }
  });
});
