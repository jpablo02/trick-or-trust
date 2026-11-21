export const PURPOSE_MAX_LENGTH = 256;

const ELLIPSIS = '…';
const FALLBACK_TOOL = 'unknown tool';
// C0 and C1 controls, DEL, and the Unicode line and paragraph separators.
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

function clean(text: string): string {
  return text.replace(CONTROL_CHARS, '').trim();
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/**
 * Challenge purpose: the full tool name first, then the key target.
 * Control characters are removed. Output is 1 to 256 UTF-16 units; longer text is cut and ends with `…`.
 */
export function buildPurpose(toolName: string, target: string): string {
  const tool = clean(toolName) || FALLBACK_TOOL;
  if (tool.length >= PURPOSE_MAX_LENGTH) {
    // No room for a target or an ellipsis: the tool name alone, cut only if longer than the limit.
    let end = PURPOSE_MAX_LENGTH;
    if (tool.length > end && isHighSurrogate(tool.charCodeAt(end - 1))) end -= 1;
    return tool.slice(0, end);
  }
  const detail = clean(target);
  const text = detail === '' ? tool : `${tool}: ${detail}`;
  if (text.length <= PURPOSE_MAX_LENGTH) return text;
  let end = PURPOSE_MAX_LENGTH - ELLIPSIS.length;
  if (isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
  return `${text.slice(0, end)}${ELLIPSIS}`;
}
