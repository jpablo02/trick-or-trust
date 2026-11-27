/**
 * Page front matter: a JSON object between two `---` lines, then the body.
 * Hand-written and total: it never throws, whatever the input.
 */

export type FrontMatterResult =
  | { readonly ok: true; readonly data: Readonly<Record<string, unknown>>; readonly body: string }
  | { readonly ok: false; readonly reason: 'no_front_matter' | 'unterminated' | 'invalid_json' | 'not_object' };

const FENCE = '---';

export function parseFrontMatter(text: unknown): FrontMatterResult {
  if (typeof text !== 'string') return { ok: false, reason: 'no_front_matter' };
  const lines = text.replace(/^\uFEFF/, '').split('\n');
  if (stripCr(lines[0] ?? '') !== FENCE) return { ok: false, reason: 'no_front_matter' };

  let close = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (stripCr(lines[i] ?? '') === FENCE) {
      close = i;
      break;
    }
  }
  if (close === -1) return { ok: false, reason: 'unterminated' };

  const json = lines.slice(1, close).join('\n');
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: 'not_object' };
  }
  const body = lines.slice(close + 1).join('\n');
  return { ok: true, data: parsed as Record<string, unknown>, body };
}

function stripCr(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}
