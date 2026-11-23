// Pure path logic for the key store check (no file system, no clock, no process state).
// All inputs are strings; the edge (`store-guard.ts`) resolves real paths and passes the results in.

/** Environment variables the expansion reads. */
export type PathEnv = Readonly<Record<string, string | undefined>>;

/** One brace-expanded glob alternative: the literal leading directories and the remaining segments. */
export interface GlobSplit {
  readonly prefix: string;
  readonly rest: readonly string[];
}

/** Brace expansion yields at most this many alternatives; more is treated as "inside" by the caller. */
export const MAX_GLOB_ALTERNATIVES = 64;
/** `extractPathTokens` returns at most this many tokens. */
export const MAX_PATH_TOKENS = 32;

const GLOB_CHARS = /[*?[\]{}]/;

function lookup(env: PathEnv, name: string, caseInsensitive: boolean): string | undefined {
  if (!caseInsensitive) return env[name];
  const wanted = name.toUpperCase();
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === wanted) return env[key];
  }
  return undefined;
}

const replaceVar = (text: string, re: RegExp, value: string | undefined): string =>
  value === undefined ? text : text.replace(re, () => value);

/**
 * Expands a leading `~` and the variables `%USERPROFILE%`, `$env:USERPROFILE`, `$HOME` and `${HOME}`
 * when they are set. Unset variables are left as written.
 */
export function expandHome(raw: string, platform: string, env: PathEnv): string {
  const win = platform === 'win32';
  const profile = lookup(env, 'USERPROFILE', win);
  const home = lookup(env, 'HOME', win);
  const tilde = win ? (profile ?? home) : (home ?? profile);
  let out = raw;
  if (tilde !== undefined && /^~(?=$|[\\/])/.test(out)) out = tilde + out.slice(1);
  out = replaceVar(out, /%USERPROFILE%|\$env:USERPROFILE\b|\$\{env:USERPROFILE\}/gi, profile);
  return replaceVar(out, win ? /\$\{HOME\}|\$HOME\b/gi : /\$\{HOME\}|\$HOME\b/g, home);
}

export function stripDevicePrefix(text: string): string {
  return text.replace(/^[\\/]{2}[?.][\\/]UNC[\\/]/i, '\\\\').replace(/^[\\/]{2}[?.][\\/]/, '');
}

function cleanSegment(seg: string, win: boolean): string {
  if (!win || seg === '.' || seg === '..') return seg;
  return seg.replace(/[. ]+$/, '');
}

function applyDotDot(out: string[], rooted: boolean): void {
  const last = out[out.length - 1];
  const atRoot = last === undefined ? rooted : out.length === 1 && /^[a-z]:$/i.test(last);
  if (atRoot) return;
  if (last === undefined || last === '..') out.push('..');
  else out.pop();
}

function resolveSegments(text: string, win: boolean, resolveDots: boolean): string {
  const rooted = text.startsWith('/');
  const out: string[] = [];
  for (const raw of text.split('/')) {
    const seg = cleanSegment(raw, win);
    if (seg === '' || seg === '.') continue;
    if (seg === '..' && resolveDots) applyDotDot(out, rooted);
    else out.push(seg);
  }
  return (rooted ? '/' : '') + out.join('/');
}

/**
 * Canonical text form of a path: home and variables expanded, device prefixes removed,
 * `\` turned into `/`, repeated separators collapsed, `.` and `..` resolved, lower case on win32
 * (with trailing dots and spaces dropped from each segment), no trailing separator.
 */
export function normalizePathText(raw: string, platform: string, env: PathEnv): string {
  const win = platform === 'win32';
  const slashed = stripDevicePrefix(expandHome(raw, platform, env)).replace(/\\/g, '/');
  return resolveSegments(win ? slashed.toLowerCase() : slashed, win, true);
}

/** True when `pathNorm` equals `rootNorm` or lies below it. `agent-other` is not under `agent`. */
export function isUnder(rootNorm: string, pathNorm: string): boolean {
  if (rootNorm === pathNorm) return true;
  return pathNorm.startsWith(rootNorm.endsWith('/') ? rootNorm : `${rootNorm}/`);
}

function matchingBrace(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    const c = text[i];
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (c === '{') depth += 1;
    else if (c === '}') depth -= 1;
    else if (c === ',' && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));
  return parts;
}

function expandBraces(pattern: string): string[] | undefined {
  const open = pattern.indexOf('{');
  const close = open === -1 ? -1 : matchingBrace(pattern, open);
  if (close === -1) return [pattern];
  const alts = splitTopLevel(pattern.slice(open + 1, close));
  let options: string[] = [];
  if (alts.length === 1) {
    options = [`{${alts[0] as string}}`];
  } else {
    for (const alt of alts) {
      const sub = expandBraces(alt);
      if (sub === undefined) return undefined;
      options.push(...sub);
    }
  }
  const tails = expandBraces(pattern.slice(close + 1));
  if (tails === undefined || options.length * tails.length > MAX_GLOB_ALTERNATIVES) return undefined;
  const head = pattern.slice(0, open);
  options = options.flatMap((opt) => tails.map((tail) => head + opt + tail));
  return options;
}

function splitOne(pattern: string): GlobSplit {
  const segs = pattern.split(/[\\/]/);
  const firstGlob = segs.findIndex((s) => GLOB_CHARS.test(s));
  const literal = firstGlob === -1 ? segs : segs.slice(0, firstGlob);
  const rest = firstGlob === -1 ? [] : segs.slice(firstGlob).filter((s) => s !== '' && s !== '.');
  let prefix = literal.join('/');
  if (prefix === '' && /^[\\/]/.test(pattern)) prefix = '/';
  return { prefix, rest };
}

/**
 * Expands `{a,b}` alternatives and splits each into its literal prefix (whole segments before the first
 * segment holding `*?[]{}`) and the remaining segments. Returns `undefined` when there are more than
 * `MAX_GLOB_ALTERNATIVES` alternatives; the caller treats that as "inside".
 */
export function splitGlob(pattern: string): readonly GlobSplit[] | undefined {
  const alts = expandBraces(pattern);
  return alts === undefined ? undefined : alts.map(splitOne);
}

const escapeRe = (c: string): string => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function classSource(pat: string, i: number): { src: string; next: number } {
  const end = pat.indexOf(']', i + 2);
  if (end === -1) return { src: escapeRe('['), next: i };
  let body = pat.slice(i + 1, end).replace(/\\/g, '\\\\').replace(/\[/g, '\\[');
  if (body.startsWith('!')) body = `^${body.slice(1)}`;
  return { src: `[${body}]`, next: end };
}

function toRegexSource(pat: string): string {
  let out = '';
  for (let i = 0; i < pat.length; i += 1) {
    const c = pat[i] as string;
    if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else if (c === '[') {
      const cls = classSource(pat, i);
      out += cls.src;
      i = cls.next;
    } else if (c === '{') {
      const close = matchingBrace(pat, i);
      out += close === -1 ? escapeRe(c) : '.*';
      if (close !== -1) i = close;
    } else out += escapeRe(c);
  }
  return out;
}

function segmentMatches(pat: string, name: string, ignoreCase: boolean): boolean {
  try {
    return new RegExp(`^${toRegexSource(pat)}$`, ignoreCase ? 'i' : '').test(name);
  } catch {
    return true;
  }
}

function alignable(rest: readonly string[], segs: readonly string[], ignoreCase: boolean): boolean {
  const n = segs.length;
  const failed = new Set<number>();
  const go = (pi: number, si: number): boolean => {
    if (si >= n) return true;
    if (pi >= rest.length) return false;
    const key = pi * (n + 1) + si;
    if (failed.has(key)) return false;
    const pat = rest[pi] as string;
    const ok =
      pat === '**'
        ? go(pi + 1, si) || go(pi, si + 1)
        : segmentMatches(pat, segs[si] as string, ignoreCase) && go(pi + 1, si + 1);
    if (!ok) failed.add(key);
    return ok;
  };
  return go(0, 0);
}

/**
 * True when a glob (literal prefix plus pattern segments) can match the store or something below it.
 * The prefix reaches the store when it is the store or under it, or when it is an ancestor and the
 * pattern segments can be aligned with the path from the ancestor to the store (`**` matches zero or
 * more segments; segments after the store are unconstrained). A pattern that cannot be converted counts
 * as a match. `ignoreCase` is for win32, where `storeNorm` is lower case.
 */
export function globReaches(
  prefixNorm: string,
  restSegments: readonly string[],
  storeNorm: string,
  ignoreCase = false,
): boolean {
  if (isUnder(storeNorm, prefixNorm)) return true;
  const ancestor = prefixNorm === '' || isUnder(prefixNorm, storeNorm);
  if (!ancestor) return false;
  const below = storeNorm.slice(prefixNorm.length).split('/').filter((s) => s !== '');
  try {
    return alignable(restSegments, below, ignoreCase);
  } catch {
    return true;
  }
}

function endsAtBoundary(hay: string, end: number): boolean {
  const c = hay[end];
  if (c === undefined || c === '/') return true;
  if (c === '.') {
    const next = hay[end + 1];
    return next === undefined || !/[\w-]/.test(next);
  }
  return !/[\w~-]/.test(c);
}

function mentionsForm(hay: string, form: string): boolean {
  if (form === '') return false;
  let i = hay.indexOf(form);
  while (i !== -1) {
    if (endsAtBoundary(hay, i + form.length)) return true;
    i = hay.indexOf(form, i + 1);
  }
  return false;
}

/**
 * True when free text names one of the (already normalized) store forms: after the same normalization
 * (text-wide separators, `..` collapsing, case, home and variables), the form occurs and is followed by
 * the end of the text, a separator, or a character that cannot continue a name.
 */
export function textNamesPath(
  text: string,
  storeForms: readonly string[],
  platform: string,
  env: PathEnv,
): boolean {
  const win = platform === 'win32';
  const expanded = expandHome(text, platform, env)
    .replace(/(?<![^\s"'`=<>|;&(])[\\/]{2}[?.][\\/]UNC[\\/]/gi, '/')
    .replace(/(?<![^\s"'`=<>|;&(])[\\/]{2}[?.][\\/]/g, ' ')
    .replace(/\\/g, '/');
  const cased = win ? expanded.toLowerCase() : expanded;
  const variants = [cased.replace(/\/{2,}/g, '/'), resolveSegments(cased, win, true)];
  return storeForms.some((form) => variants.some((hay) => mentionsForm(hay, form)));
}

const TOKEN_RE =
  /(?:[A-Za-z]:[\\/]|[\\/]{1,2}|~[\\/]?|%[A-Za-z_]+%|\$env:\w+|\$\{\w+\}|\$\w+)[^\s"'`<>|*?;&()]*/g;

/** Up to `MAX_PATH_TOKENS` distinct absolute-looking tokens (drive, UNC, rooted, `~`, `%VAR%`, `$VAR`). */
export function extractPathTokens(text: string): string[] {
  const seen = new Set<string>();
  const plain = text
    .replace(/(?<![^\s"'`=<>|;&(])[\\/]{2}[?.][\\/]UNC[\\/]/gi, '\\\\')
    .replace(/(?<![^\s"'`=<>|;&(])[\\/]{2}[?.][\\/]/g, '');
  for (const match of plain.matchAll(TOKEN_RE)) {
    seen.add(match[0]);
    if (seen.size >= MAX_PATH_TOKENS) break;
  }
  return [...seen];
}
