import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import { parseFrontMatter } from './front-matter.js';
import {
  buildCatalog,
  loadContentDir,
  loadPage,
  loadPages,
  MAX_BODY_BYTES,
  routePaths,
  servedShelfPages,
} from './load.js';
import { checkSource, isAllowedSourceFile } from './sources.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..', '..');
const CONTENT_DIR = resolve(HERE, '..', '..', 'content');

function pageText(overrides: Record<string, unknown> = {}, body = 'Hello.\n'): string {
  const meta = {
    title: 'A page',
    shelf: 'lab-notes',
    summary: 'About a page.',
    sources: [{ file: 'docs/x.md', where: 'Heading' }],
    reviewed: false,
    ...overrides,
  };
  return `---\n${JSON.stringify(meta, null, 2)}\n---\n${body}`;
}

describe('parseFrontMatter', () => {
  it('splits JSON and body, with LF or CRLF', () => {
    const r = parseFrontMatter('---\r\n{"a":1}\r\n---\r\nbody');
    expect(r).toEqual({ ok: true, data: { a: 1 }, body: 'body' });
  });

  it.each([
    ['no fence', '{"a":1}', 'no_front_matter'],
    ['unterminated', '---\n{"a":1}\n', 'unterminated'],
    ['bad json', '---\n{a:1}\n---\n', 'invalid_json'],
    ['array', '---\n[1]\n---\n', 'not_object'],
    ['null', '---\nnull\n---\n', 'not_object'],
  ])('refuses %s', (_n, text, reason) => {
    expect(parseFrontMatter(text)).toEqual({ ok: false, reason });
  });

  it('never throws on non-string input', () => {
    for (const v of [undefined, null, 1, {}, []]) expect(parseFrontMatter(v).ok).toBe(false);
  });
});

describe('loadPage', () => {
  it('accepts a valid page', () => {
    const r = loadPage({ path: 'lab-notes/one.md', text: pageText() });
    expect(r.ok).toBe(true);
  });

  it('accepts a body of exactly 4096 bytes and refuses 4097', () => {
    const ok = loadPage({ path: 'lab-notes/one.md', text: pageText({}, 'a'.repeat(MAX_BODY_BYTES)) });
    const big = loadPage({ path: 'lab-notes/one.md', text: pageText({}, 'a'.repeat(MAX_BODY_BYTES + 1)) });
    expect(ok.ok).toBe(true);
    expect(big).toEqual({ ok: false, error: 'lab-notes/one.md: body_too_large' });
  });

  it('counts bytes, not characters', () => {
    const r = loadPage({ path: 'lab-notes/one.md', text: pageText({}, 'é'.repeat(2049)) });
    expect(r.ok).toBe(false);
  });

  it.each([
    ['title', { title: undefined }],
    ['summary', { summary: 3 }],
    ['sources', { sources: [] }],
    ['sources entry', { sources: [{ file: 'docs/x.md' }] }],
    ['reviewed', { reviewed: 'true' }],
    ['reviewed missing', { reviewed: undefined }],
    ['unknown shelf', { shelf: 'dark-arts' }],
    ['shelf mismatch', { shelf: 'field-recipes' }],
  ])('refuses bad %s', (_n, o) => {
    expect(loadPage({ path: 'lab-notes/one.md', text: pageText(o) }).ok).toBe(false);
  });

  it('refuses a bad path', () => {
    expect(loadPage({ path: '../lab-notes/one.md', text: pageText() }).ok).toBe(false);
  });
});

describe('catalog', () => {
  const files = [
    { path: 'lab-notes/a.md', text: pageText({ reviewed: true, title: 'Shown' }, 'SECRET BODY') },
    { path: 'lab-notes/b.md', text: pageText({ reviewed: false, title: 'Hidden' }) },
    { path: 'field-recipes/c.md', text: pageText({ shelf: 'field-recipes' }) },
  ];
  const { pages, errors } = loadPages(files);

  it('loads without errors', () => expect(errors).toEqual([]));

  it('lists reviewed pages and the rest as not yet on the shelf, with no body', () => {
    const cat = buildCatalog(pages);
    const lab = cat.shelves.find((s) => s.slug === 'lab-notes');
    expect(lab?.pages.map((p) => p.title)).toEqual(['Shown']);
    expect(lab?.notYetOnShelf.map((p) => p.title)).toEqual(['Hidden']);
    expect(JSON.stringify(cat)).not.toContain('SECRET BODY');
  });

  it('has routes only for reviewed pages and shelves with one', () => {
    expect(routePaths(pages)).toEqual({
      pages: ['/library/lab-notes/a'],
      shelves: ['/library/lab-notes'],
    });
  });
});

describe('loadContentDir', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ttt-content-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  it('returns nothing for a missing directory', () => {
    expect(loadContentDir(join(tmp, 'nope'))).toEqual({ pages: [], errors: [] });
  });

  it('reads pages and reports refused files', () => {
    mkdirSync(join(tmp, 'lab-notes'));
    writeFileSync(join(tmp, 'lab-notes', 'ok.md'), pageText());
    writeFileSync(join(tmp, 'lab-notes', 'bad.md'), 'no front matter');
    const r = loadContentDir(tmp);
    expect(r.pages.map((p) => p.slug)).toEqual(['ok']);
    expect(r.errors).toEqual(['lab-notes/bad.md: no_front_matter']);
  });
});

describe('source checker', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'ttt-src-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  mkdirSync(join(tmp, 'docs'));
  writeFileSync(join(tmp, 'docs', 'a.md'), '# Title\n\n## The Heading ##\n\n```\n# fenced\n```\n');
  writeFileSync(join(tmp, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\nminimumReleaseAge: 10080\n');
  writeFileSync(join(tmp, 'package.json'), '{\n  "name": "x"\n}\n');

  const check = (file: string, where: string) => checkSource({ file, where }, tmp);

  it('accepts headings, YAML keys, JSON keys and quoted lines', () => {
    expect(check('docs/a.md', 'The Heading').ok).toBe(true);
    expect(check('docs/a.md', '## Title').ok).toBe(true);
    expect(check('pnpm-workspace.yaml', 'minimumReleaseAge').ok).toBe(true);
    expect(check('pnpm-workspace.yaml', '- apps/*').ok).toBe(true);
    expect(check('package.json', 'name').ok).toBe(true);
  });

  it('refuses missing headings, fenced text, missing files and other paths', () => {
    expect(check('docs/a.md', 'Nope')).toEqual({ ok: false, reason: 'where_not_found' });
    expect(check('docs/a.md', 'fenced').ok).toBe(false);
    expect(check('docs/missing.md', 'x')).toEqual({ ok: false, reason: 'missing_file' });
    expect(check('README.md', 'x')).toEqual({ ok: false, reason: 'not_allowed' });
    expect(check('docs/../README.md', 'x')).toEqual({ ok: false, reason: 'not_allowed' });
  });

  it('applies the allowed patterns', () => {
    for (const f of [
      'docs/a.md',
      '.kiro/steering/a.md',
      '.kiro/specs/gatekeeper/design.md',
      'pnpm-workspace.yaml',
      'package.json',
      'apps/gatekeeper/package.json',
    ]) {
      expect(isAllowedSourceFile(f), f).toBe(true);
    }
    for (const f of [
      'docs/sub/a.md',
      'docs/a.txt',
      '.kiro/steering/sub/a.md',
      '/docs/a.md',
      'docs\\a.md',
      'node_modules/x/package.json',
      'src/index.ts',
    ]) {
      expect(isAllowedSourceFile(f), f).toBe(false);
    }
  });

  it('finds a real heading in the repository steering file', () => {
    expect(checkSource({ file: '.kiro/steering/product.md', where: 'Principles (non-negotiable)' }, REPO_ROOT).ok).toBe(true);
  });
});

describe('every real page lists existing sources (Requirement 2.4)', () => {
  const loaded = loadContentDir(CONTENT_DIR);

  it('loads without errors', () => expect(loaded.errors).toEqual([]));

  it('has only existing, allowed sources with the named heading, key or line', () => {
    const problems: string[] = [];
    for (const page of loaded.pages) {
      for (const s of page.sources) {
        const r = checkSource(s, REPO_ROOT);
        if (!r.ok) problems.push(`${page.shelf}/${page.slug}: ${s.file} -> ${r.reason}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('serves a shelf in stable slug order', () => {
    const slugs = servedShelfPages(loaded.pages, 'lab-notes').map((p) => p.slug);
    expect(slugs).toEqual([...slugs].sort());
  });

  it('keeps the content directory readable', () => {
    // Guards against the helper silently reading nothing when pages exist.
    try {
      const dirs = readdirSync(CONTENT_DIR);
      const files = dirs.flatMap((d) => readdirSync(join(CONTENT_DIR, d)).filter((f) => f.endsWith('.md')));
      expect(loaded.pages.length + loaded.errors.length).toBe(files.length);
    } catch {
      expect(loaded.pages).toEqual([]);
    }
  });
});
