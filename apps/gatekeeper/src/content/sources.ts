import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { SourceRef } from './load.js';

const ALLOWED_FILE_PATTERNS: readonly RegExp[] = [
  /^docs\/[^/]+\.md$/,
  /^\.kiro\/steering\/[^/]+\.md$/,
  /^\.kiro\/specs\/.+/,
  /^pnpm-workspace\.yaml$/,
  /^(?:.+\/)?package\.json$/,
];

export type SourceCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'not_allowed' | 'missing_file' | 'where_not_found' };

/** True when the path is a plain repository-relative path that matches an allowed pattern. */
export function isAllowedSourceFile(file: string): boolean {
  if (file.length === 0 || file.length > 300) return false;
  if (file.includes('\\') || file.includes('\0') || file.startsWith('/')) return false;
  const segments = file.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..' || s === 'node_modules')) {
    return false;
  }
  return ALLOWED_FILE_PATTERNS.some((re) => re.test(file));
}

/** True when a Markdown line is a heading whose text equals `where` (leading `#` ignored). */
export function markdownHasHeading(text: string, where: string): boolean {
  const wanted = where.replace(/^#+\s*/, '').trim();
  if (wanted.length === 0) return false;
  let inFence = false;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (m !== null && (m[1] ?? '').trim() === wanted) return true;
  }
  return false;
}

/** True when `where` is a quoted line or a key of a non-Markdown file. */
export function fileHasLineOrKey(text: string, where: string): boolean {
  const wanted = where.trim();
  if (wanted.length === 0) return false;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '').trim();
    if (line === wanted) return true;
    if (line.startsWith(`${wanted}:`)) return true; // YAML key
    if (line.startsWith(`"${wanted}"`) && line.slice(wanted.length + 2).trimStart().startsWith(':')) {
      return true; // JSON key
    }
  }
  return false;
}

/** Checks one source entry against the files under `repoRoot`. Total. */
export function checkSource(
  source: SourceRef,
  repoRoot: string,
  readText: (path: string) => string = (p) => readFileSync(p, 'utf8'),
): SourceCheck {
  if (!isAllowedSourceFile(source.file)) return { ok: false, reason: 'not_allowed' };
  let text: string;
  try {
    text = readText(join(repoRoot, ...source.file.split('/')));
  } catch {
    return { ok: false, reason: 'missing_file' };
  }
  const found = source.file.endsWith('.md')
    ? markdownHasHeading(text, source.where)
    : fileHasLineOrKey(text, source.where);
  return found ? { ok: true } : { ok: false, reason: 'where_not_found' };
}
