// Pure, total, browser-safe helpers to inspect a Challenge purpose. No Node imports.

/** Separator the Purpose_Builder puts between the start and the end of a shortened Purpose. */
export const SHORTENED_MARKER = ' … ';

/** What the Guard writes in place of a secret. Browser-safe copy of the text `redact` uses. */
export const REDACTED_MARKER = '[redacted]';

export interface PurposeInspection {
  /** True when the Purpose holds the literal REDACTED_MARKER (a secret was replaced, or someone typed it). */
  readonly redactedFound: boolean;
  /** True when the Purpose contains SHORTENED_MARKER. */
  readonly shortened: boolean;
  /** True when the Purpose has a Hidden_Character or a Hidden_Character_Escape. */
  readonly hiddenFound: boolean;
}

const HIDDEN_RE = /^\p{Cf}$/u;
const HIDDEN_OR_ESCAPE_RE = /\p{Cf}|<U\+[0-9A-F]{4,6}>/u;

/** C0 controls, DEL, C1 controls, U+2028 and U+2029. `ch` is one code point. */
export function isControlCodePoint(ch: string): boolean {
  const cp = ch.codePointAt(0);
  if (cp === undefined) return false;
  return cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f) || cp === 0x2028 || cp === 0x2029;
}

/** Unicode format character (category Cf): bidi controls, zero-width, BOM, tags. */
export function isHiddenCodePoint(ch: string): boolean {
  return HIDDEN_RE.test(ch);
}

/** `<U+202E>`: upper case hex, at least 4 digits. */
export function hiddenEscape(ch: string): string {
  const cp = ch.codePointAt(0) ?? 0;
  return `<U+${cp.toString(16).toUpperCase().padStart(4, '0')}>`;
}

/** Replaces every hidden code point by its escape. */
export function escapeHidden(text: string): string {
  let out = '';
  for (const ch of text) out += isHiddenCodePoint(ch) ? hiddenEscape(ch) : ch;
  return out;
}

/** Removes every control code point. */
export function stripControls(text: string): string {
  let out = '';
  for (const ch of text) if (!isControlCodePoint(ch)) out += ch;
  return out;
}

/** `X: X` becomes `X`. Anything else is returned unchanged. */
export function collapseRepeatedPurpose(purpose: string): string {
  const at = purpose.indexOf(': ');
  if (at <= 0) return purpose;
  const before = purpose.slice(0, at);
  return before === purpose.slice(at + 2) ? before : purpose;
}

/** What the Owner reads: collapsed, with hidden characters made visible. */
export function displayPurpose(purpose: string): string {
  return escapeHidden(collapseRepeatedPurpose(purpose));
}

/** Looks at the raw Purpose. Total: never throws. */
export function inspectPurpose(purpose: string): PurposeInspection {
  return {
    shortened: purpose.includes(SHORTENED_MARKER),
    hiddenFound: HIDDEN_OR_ESCAPE_RE.test(purpose),
    redactedFound: purpose.includes(REDACTED_MARKER),
  };
}
