import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Validates: Requirements 1.1, 1.2, 1.3, 10.9, 15.1, 15.2, 15.13

const doctorDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(doctorDir, '..', '..');
const srcDir = join(doctorDir, 'src');

const norm = (p: string): string => relative(doctorDir, p).replaceAll('\\', '/');
const text = (p: string): string => readFileSync(p, 'utf8');
const json = (p: string): Record<string, unknown> => JSON.parse(text(p)) as Record<string, unknown>;

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const isTest = (p: string): boolean => /\.test\.[cm]?[jt]s$/.test(p);
const srcFiles = walk(srcDir).filter((p) => p.endsWith('.ts'));
const nonTestSrc = srcFiles.filter((p) => !isTest(p));
const binFiles = walk(join(doctorDir, 'bin'));
const runtimeFiles = [...nonTestSrc, ...binFiles];

function docFiles(): string[] {
  const out: string[] = [];
  const docsDir = join(repoRoot, 'docs');
  if (existsSync(docsDir)) out.push(...walk(docsDir).filter((p) => p.endsWith('.md')));
  for (const p of [join(repoRoot, 'README.md'), join(doctorDir, 'README.md')]) {
    if (existsSync(p)) out.push(p);
  }
  return out;
}

describe('package wiring', () => {
  it('depends only on seal and guard with workspace:*; test tools are devDependencies', () => {
    const pkg = json(join(doctorDir, 'package.json'));
    expect(pkg.dependencies).toEqual({
      '@trick-or-trust/guard': 'workspace:*',
      '@trick-or-trust/seal': 'workspace:*',
    });
    const dev = pkg.devDependencies as Record<string, string>;
    expect(dev).toHaveProperty('vitest');
    expect(dev).toHaveProperty('fast-check');
  });

  it('root package.json defines ttt-doctor and no script named doctor', () => {
    const scripts = json(join(repoRoot, 'package.json')).scripts as Record<string, string>;
    expect(scripts['ttt-doctor']).toBeTruthy();
    expect(Object.keys(scripts)).not.toContain('doctor');
  });

  it('pnpm-workspace.yaml contains tools/*', () => {
    expect(text(join(repoRoot, 'pnpm-workspace.yaml'))).toMatch(/^\s*-\s*['"]?tools\/\*['"]?\s*$/m);
  });
});

describe('source rules', () => {
  it('has no npx in Doctor sources, launchers or docs', () => {
    // A sentence that forbids npx ("never npx") is allowed; any other mention is not.
    const offenders: string[] = [];
    for (const file of [...srcFiles, ...binFiles, ...docFiles()]) {
      if (file.endsWith('architecture.test.ts')) continue;
      for (const line of text(file).split(/\r?\n/)) {
        if (/\bnpx\b/.test(line) && !/\b(never|not|no)\b/i.test(line)) {
          offenders.push(`${relative(repoRoot, file)}: ${line.trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('uses child_process, fetch and process.exit only in the allowed edge files', () => {
    const allowed = {
      childProcess: new Set(['src/real-ports.ts']),
      fetch: new Set(['src/real-ports.ts']),
      exit: new Set(['src/main.ts', 'bin/doctor.mjs', 'bin/launcher.mjs']),
    };
    const rules: Array<[string, RegExp, Set<string>]> = [
      ['child_process', /child_process/, allowed.childProcess],
      ['fetch', /\bfetch\s*\(/, allowed.fetch],
      ['process.exit', /process\.exit\s*\(/, allowed.exit],
    ];
    const bad: string[] = [];
    for (const file of runtimeFiles) {
      const rel = norm(file);
      const body = text(file);
      for (const [name, re, ok] of rules) {
        if (re.test(body) && !ok.has(rel)) bad.push(`${rel}: ${name}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('agent-status.ts reaches processes only through the guard adapters', () => {
    expect(text(join(srcDir, 'agent-status.ts'))).not.toMatch(/child_process|execFile|spawn/);
  });

  it('imports no node:fs write function in non-test source files', () => {
    const write =
      /\b(writeFile|writeFileSync|appendFile|appendFileSync|rm|rmSync|rmdir|rmdirSync|mkdir|mkdirSync|mkdtemp|unlink|unlinkSync|rename|renameSync|copyFile|copyFileSync|cp|cpSync|truncate|truncateSync|createWriteStream|symlink|link|chmod|chown|utimes)\b/;
    const importRe = /import\s+([^;]*?)\s+from\s+['"](?:node:)?fs(?:\/promises)?['"]/g;
    const bad: string[] = [];
    for (const file of nonTestSrc) {
      const body = text(file);
      for (const m of body.matchAll(importRe)) {
        const clause = m[1] ?? '';
        // Namespace or default imports expose every function, including writers.
        if (/\*\s+as\s|^\s*[A-Za-z_$][\w$]*\s*(,|$)/.test(clause) || write.test(clause)) {
          bad.push(`${norm(file)}: ${clause.trim()}`);
        }
      }
      if (/require\(\s*['"](?:node:)?fs/.test(body)) bad.push(`${norm(file)}: require(fs)`);
    }
    expect(bad).toEqual([]);
  });

  it('contains no LLM client', () => {
    const llm = /\b(openai|anthropic|@aws-sdk\/client-bedrock\w*|@google\/generative-ai|langchain|ollama|cohere-ai|mistralai)\b/i;
    const bad = [...runtimeFiles, join(doctorDir, 'package.json')]
      .filter((p) => llm.test(text(p)))
      .map(norm);
    expect(bad).toEqual([]);
  });

  it('keeps fast-check properties only in *.property.test.ts files', () => {
    const runsProperty = new RegExp(['fc\\.(?:assert', 'asyncProperty', 'property)\\('].join('|'));
    const bad = srcFiles
      .filter((p) => !p.endsWith('architecture.test.ts'))
      .filter((p) => runsProperty.test(text(p)) && !p.endsWith('.property.test.ts'))
      .map(norm);
    expect(bad).toEqual([]);
  });

  it('never writes the built-in pnpm command wording except to say it is built in', () => {
    const phrase = ['pnpm', 'doctor'].join(' ');
    const bad: string[] = [];
    for (const file of [...runtimeFiles, ...docFiles(), ...srcFiles.filter(isTest)]) {
      if (file.endsWith('architecture.test.ts')) continue;
      for (const line of text(file).split(/\r?\n/)) {
        if (line.includes(phrase) && !/built-in/i.test(line)) bad.push(`${relative(repoRoot, file)}: ${line.trim()}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
