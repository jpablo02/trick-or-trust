import { SHORTENED_MARKER, hiddenEscape, isControlCodePoint, isHiddenCodePoint } from '../wire/index.js';

export const PURPOSE_MAX_LENGTH = 256;
const TAIL_TARGET = 96;
const FALLBACK_TOOL = 'unknown tool';
const WHITESPACE = /^\s$/u;

/**
 * Cleaned text as atoms: one code point each, one whole escape per hidden character.
 * Controls are dropped. Hidden (Cf) characters are escaped before the trim, so a BOM is not trimmed away.
 */
export function cleanAtoms(input: string): string[] {
  const atoms: string[] = [];
  for (const ch of input) {
    if (isControlCodePoint(ch)) continue;
    atoms.push(isHiddenCodePoint(ch) ? hiddenEscape(ch) : ch);
  }
  let start = 0;
  let end = atoms.length;
  while (start < end && WHITESPACE.test(atoms[start] as string)) start += 1;
  while (end > start && WHITESPACE.test(atoms[end - 1] as string)) end -= 1;
  return atoms.slice(start, end);
}

function length(atoms: readonly string[]): number {
  let n = 0;
  for (const a of atoms) n += a.length;
  return n;
}

/**
 * Challenge purpose: the tool name, then the key target (omitted when equal to the tool).
 * Output is at most 256 UTF-16 units. Longer text keeps its start and its end, joined by SHORTENED_MARKER.
 * Cuts fall on whole atoms, so no surrogate pair or hidden-character escape is split.
 */
export function buildPurpose(toolName: string, target: string): string {
  const toolAtoms = cleanAtoms(toolName);
  const tool = toolAtoms.length > 0 ? toolAtoms : [...FALLBACK_TOOL];
  const detail = cleanAtoms(target);
  const same = detail.length === 0 || detail.join('') === tool.join('');
  const atoms = same ? tool : [...tool, ':', ' ', ...detail];
  if (length(atoms) <= PURPOSE_MAX_LENGTH) return atoms.join('');

  let tailStart = atoms.length;
  let tailLen = 0;
  while (tailStart > 0 && tailLen + (atoms[tailStart - 1] as string).length <= TAIL_TARGET) {
    tailStart -= 1;
    tailLen += (atoms[tailStart] as string).length;
  }
  const headBudget = PURPOSE_MAX_LENGTH - SHORTENED_MARKER.length - tailLen;
  let headEnd = 0;
  let headLen = 0;
  while (headEnd < tailStart && headLen + (atoms[headEnd] as string).length <= headBudget) {
    headLen += (atoms[headEnd] as string).length;
    headEnd += 1;
  }
  return atoms.slice(0, headEnd).join('') + SHORTENED_MARKER + atoms.slice(tailStart).join('');
}
