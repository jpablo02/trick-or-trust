import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { parseFrontMatter } from './front-matter.js';

/** Largest body of a page, in bytes, after the front matter. */
export const MAX_BODY_BYTES = 4096;
/** Largest page file the loader reads from disk, in bytes. */
export const MAX_FILE_BYTES = 16 * 1024;
const MAX_SOURCES = 10;
const MAX_FIELD_LENGTH = 300;

/** The three shelves, in display order. */
export const SHELVES = [
  { slug: 'lab-notes', title: 'Lab notes' },
  { slug: 'field-recipes', title: 'Field recipes' },
  { slug: 'keeping-your-agent-safe', title: 'Keeping your agent safe' },
] as const;

export type ShelfSlug = (typeof SHELVES)[number]['slug'];

export interface SourceRef {
  readonly file: string;
  readonly where: string;
}

export interface Page {
  readonly slug: string;
  readonly shelf: ShelfSlug;
  readonly title: string;
  readonly summary: string;
  readonly sources: readonly SourceRef[];
  readonly reviewed: boolean;
  readonly body: string;
}

export type LoadPageResult =
  | { readonly ok: true; readonly page: Page }
  | { readonly ok: false; readonly error: string };

export interface PageFile {
  /** Path relative to the content directory, with `/`: `<shelf>/<page>.md`. */
  readonly path: string;
  readonly text: string;
}

const PAGE_PATH = /^([a-z0-9][a-z0-9-]{0,63})\/([a-z0-9][a-z0-9-]{0,63})\.md$/;

function isShelf(value: string): value is ShelfSlug {
  return SHELVES.some((s) => s.slug === value);
}

function textField(data: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const v = data[key];
  if (typeof v !== 'string') return undefined;
  const trimmed = v.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_FIELD_LENGTH) return undefined;
  return v;
}

function parseSources(value: unknown): SourceRef[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SOURCES) return undefined;
  const out: SourceRef[] = [];
  for (const entry of value as unknown[]) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return undefined;
    const e = entry as Record<string, unknown>;
    const file = textField(e, 'file');
    const where = textField(e, 'where');
    if (file === undefined || where === undefined) return undefined;
    out.push({ file, where });
  }
  return out;
}

/** Validates one page file. Total: returns an error string, never throws. */
export function loadPage(file: PageFile): LoadPageResult {
  try {
    const m = PAGE_PATH.exec(file.path);
    if (m === null) return fail(file.path, 'bad_path');
    const dirShelf = m[1] ?? '';
    const slug = m[2] ?? '';

    const fm = parseFrontMatter(file.text);
    if (!fm.ok) return fail(file.path, fm.reason);

    const title = textField(fm.data, 'title');
    const summary = textField(fm.data, 'summary');
    const shelf = textField(fm.data, 'shelf');
    const sources = parseSources(fm.data.sources);
    const reviewed = fm.data.reviewed;
    if (title === undefined) return fail(file.path, 'bad_title');
    if (summary === undefined) return fail(file.path, 'bad_summary');
    if (shelf === undefined) return fail(file.path, 'bad_shelf');
    if (sources === undefined) return fail(file.path, 'bad_sources');
    if (typeof reviewed !== 'boolean') return fail(file.path, 'bad_reviewed');
    if (!isShelf(shelf)) return fail(file.path, 'unknown_shelf');
    if (shelf !== dirShelf) return fail(file.path, 'shelf_mismatch');
    if (new TextEncoder().encode(fm.body).length > MAX_BODY_BYTES) {
      return fail(file.path, 'body_too_large');
    }
    return { ok: true, page: { slug, shelf, title, summary, sources, reviewed, body: fm.body } };
  } catch {
    return fail(file.path, 'unreadable');
  }
}

function fail(path: string, reason: string): LoadPageResult {
  return { ok: false, error: `${path}: ${reason}` };
}

export interface LoadedContent {
  readonly pages: readonly Page[];
  /** One entry per refused file. The app refuses to start when this is not empty. */
  readonly errors: readonly string[];
}

/** Loads and validates many page files. Pages are sorted by shelf order, then slug. */
export function loadPages(files: readonly PageFile[]): LoadedContent {
  const pages: Page[] = [];
  const errors: string[] = [];
  for (const f of files) {
    const r = loadPage(f);
    if (r.ok) pages.push(r.page);
    else errors.push(r.error);
  }
  pages.sort((a, b) => shelfIndex(a.shelf) - shelfIndex(b.shelf) || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  return { pages, errors };
}

function shelfIndex(slug: ShelfSlug): number {
  return SHELVES.findIndex((s) => s.slug === slug);
}

/** Reads `<dir>/<shelf>/<page>.md` from disk. A missing directory gives no pages. */
export function loadContentDir(dir: string): LoadedContent {
  const files: PageFile[] = [];
  const errors: string[] = [];
  let shelves: string[];
  try {
    shelves = readdirSync(dir).sort();
  } catch {
    return { pages: [], errors: [] };
  }
  for (const shelf of shelves) {
    const shelfDir = join(dir, shelf);
    try {
      if (!statSync(shelfDir).isDirectory()) continue;
      for (const name of readdirSync(shelfDir).sort()) {
        if (!name.endsWith('.md')) continue;
        const rel = `${shelf}/${name}`;
        const full = join(shelfDir, name);
        if (statSync(full).size > MAX_FILE_BYTES) {
          errors.push(`${rel}: file_too_large`);
          continue;
        }
        files.push({ path: rel, text: readFileSync(full, 'utf8') });
      }
    } catch {
      errors.push(`${shelf}: unreadable`);
    }
  }
  const loaded = loadPages(files);
  return { pages: loaded.pages, errors: [...errors, ...loaded.errors] };
}

/** Only a page whose `reviewed` is exactly `true` is served. */
export function servedPages(pages: readonly Page[]): Page[] {
  return pages.filter((p) => p.reviewed === true);
}

/** The reviewed pages of one shelf in stable order (by slug). */
export function servedShelfPages(pages: readonly Page[], shelf: ShelfSlug): Page[] {
  return servedPages(pages)
    .filter((p) => p.shelf === shelf)
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
}

/** Paths of the paid routes: one per reviewed page, one per shelf with a reviewed page. */
export function routePaths(pages: readonly Page[]): { pages: string[]; shelves: string[] } {
  const served = servedPages(pages);
  const shelves = SHELVES.filter((s) => served.some((p) => p.shelf === s.slug)).map(
    (s) => `/library/${s.slug}`,
  );
  return { pages: served.map((p) => `/library/${p.shelf}/${p.slug}`), shelves };
}

export interface CatalogPage {
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly sources: readonly SourceRef[];
}

export interface CatalogShelf {
  readonly slug: ShelfSlug;
  readonly title: string;
  /** Reviewed pages. These are the only ones with a route. */
  readonly pages: readonly CatalogPage[];
  /** Pages that are not reviewed: listed by title only, status "not yet on the shelf". */
  readonly notYetOnShelf: readonly { readonly slug: string; readonly title: string }[];
}

/** The catalog never holds a page body. */
export function buildCatalog(pages: readonly Page[]): { shelves: CatalogShelf[] } {
  return {
    shelves: SHELVES.map((s) => {
      const own = pages.filter((p) => p.shelf === s.slug);
      return {
        slug: s.slug,
        title: s.title,
        pages: own
          .filter((p) => p.reviewed === true)
          .map((p) => ({ slug: p.slug, title: p.title, summary: p.summary, sources: p.sources })),
        notYetOnShelf: own
          .filter((p) => p.reviewed !== true)
          .map((p) => ({ slug: p.slug, title: p.title })),
      };
    }),
  };
}
