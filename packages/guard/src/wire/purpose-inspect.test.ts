import { describe, expect, it } from 'vitest';
import {
  SHORTENED_MARKER,
  collapseRepeatedPurpose,
  displayPurpose,
  escapeHidden,
  hiddenEscape,
  inspectPurpose,
  isControlCodePoint,
  isHiddenCodePoint,
  stripControls,
} from './purpose-inspect.js';

describe('purpose-inspect', () => {
  it('detects the shortened marker', () => {
    expect(inspectPurpose(`start${SHORTENED_MARKER}end`)).toEqual({
      shortened: true,
      hiddenFound: false,
      redactedFound: false,
    });
    expect(inspectPurpose('start … end').shortened).toBe(true);
    expect(inspectPurpose('start…end').shortened).toBe(false);
  });

  it('escapes with upper-case hex, at least 4 digits', () => {
    expect(hiddenEscape('\u202e')).toBe('<U+202E>');
    expect(hiddenEscape('\ufeff')).toBe('<U+FEFF>');
    expect(hiddenEscape('\u{e0041}')).toBe('<U+E0041>');
    expect(hiddenEscape('\u00ad')).toBe('<U+00AD>');
  });

  it('flags BOM, bidi and tag characters as hidden', () => {
    for (const ch of ['\ufeff', '\u202e', '\u2066', '\u200b', '\u{e0041}']) {
      expect(isHiddenCodePoint(ch)).toBe(true);
      expect(inspectPurpose(`a${ch}b`).hiddenFound).toBe(true);
      expect(escapeHidden(`a${ch}b`)).toBe(`a${hiddenEscape(ch)}b`);
    }
    expect(isHiddenCodePoint('a')).toBe(false);
  });

  it('treats a typed escape as hidden found', () => {
    expect(inspectPurpose('echo <U+202E>').hiddenFound).toBe(true);
    expect(inspectPurpose('echo <U+202>').hiddenFound).toBe(false);
    expect(inspectPurpose('echo <u+202e>').hiddenFound).toBe(false);
  });

  it('classifies control code points and strips them', () => {
    for (const ch of ['\n', '\t', '\x00', '\x7f', '\x85', '\u2028', '\u2029']) {
      expect(isControlCodePoint(ch)).toBe(true);
    }
    expect(isControlCodePoint('a')).toBe(false);
    expect(stripControls('a\nb\u2028c\x00d')).toBe('abcd');
  });

  it('collapses `X: X` to `X`', () => {
    expect(collapseRepeatedPurpose('echo hola: echo hola')).toBe('echo hola');
    expect(displayPurpose('echo hola: echo hola')).toBe('echo hola');
  });

  it('leaves `X: Y` unchanged', () => {
    expect(collapseRepeatedPurpose('book: clinic')).toBe('book: clinic');
    expect(collapseRepeatedPurpose('no separator')).toBe('no separator');
    expect(collapseRepeatedPurpose(': x')).toBe(': x');
  });

  it('displayPurpose never shows a raw hidden character', () => {
    expect(displayPurpose('rm\u202e fdp')).toBe('rm<U+202E> fdp');
  });

  it('does not throw on lone surrogates', () => {
    expect(() => inspectPurpose('a\ud800b')).not.toThrow();
    expect(() => displayPurpose('a\udc00b')).not.toThrow();
  });
});
