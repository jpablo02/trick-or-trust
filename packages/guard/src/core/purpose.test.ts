import { describe, expect, it } from 'vitest';
import { SHORTENED_MARKER } from '../wire/index.js';
import { buildPurpose } from './purpose.js';

describe('buildPurpose', () => {
  it('puts the tool name first, then the target', () => {
    expect(buildPurpose('Bash', 'rm -rf build')).toBe('Bash: rm -rf build');
  });

  it('returns only the tool name when the target is empty', () => {
    expect(buildPurpose('Write', '')).toBe('Write');
  });

  it('removes control characters', () => {
    expect(buildPurpose('Ba\u0000sh', 'ls\n\r\t-la\u007f\u2028')).toBe('Bash: ls-la');
  });

  it('never returns an empty string', () => {
    expect(buildPurpose('\u0001', '\u0002').length).toBeGreaterThan(0);
  });

  it('keeps a text of exactly 256 characters', () => {
    const text = buildPurpose('T', 'x'.repeat(253));
    expect(text).toHaveLength(256);
    expect(text.endsWith('…')).toBe(false);
  });

  it('keeps head and tail of longer text, joined by the marker, within 256', () => {
    const text = buildPurpose('mcp__server__tool', `${'y'.repeat(500)}END`);
    expect(text).toHaveLength(256);
    expect(text.startsWith('mcp__server__tool: yyy')).toBe(true);
    expect(text.endsWith('yyyEND')).toBe(true);
    expect(text.split(SHORTENED_MARKER)).toHaveLength(2);
    expect(text.split(SHORTENED_MARKER)[1]).toHaveLength(96);
  });

  it('shows the end of the target for a very long tool name', () => {
    const text = buildPurpose('a'.repeat(400), 'x');
    expect(text.length).toBeLessThanOrEqual(256);
    expect(text.endsWith(': x')).toBe(true);
    expect(text).toContain(SHORTENED_MARKER);
  });

  it('returns a 256-character tool name whole when the target is equal', () => {
    const tool = 'b'.repeat(256);
    expect(buildPurpose(tool, tool)).toBe(tool);
  });

  it('collapses a target equal to the tool, also after cleaning', () => {
    expect(buildPurpose('echo hola', 'echo\u0000 hola')).toBe('echo hola');
  });

  it('escapes hidden characters before trimming', () => {
    expect(buildPurpose('Bash', '\uFEFFls')).toBe('Bash: <U+FEFF>ls');
    expect(buildPurpose('Bash', 'a\u202Eb')).toBe('Bash: a<U+202E>b');
  });

  it('keeps text of 255 units whole and shortens text of 257 units', () => {
    const below = buildPurpose('T', 'x'.repeat(252));
    expect(below).toHaveLength(255);
    expect(below).not.toContain(SHORTENED_MARKER);
    const above = buildPurpose('T', 'x'.repeat(254));
    expect(above.length).toBeLessThanOrEqual(256);
    expect(above).toContain(SHORTENED_MARKER);
  });

  it('keeps whole astral characters on both sides of the cuts', () => {
    const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
    // The emoji falls just past the head budget and just before the tail.
    const target = `${'x'.repeat(154)}😀${'y'.repeat(200)}😀${'z'.repeat(95)}`;
    const text = buildPurpose('T', target);
    const [head, tail] = text.split(SHORTENED_MARKER) as [string, string];
    expect(text.length).toBeLessThanOrEqual(256);
    expect(text).not.toMatch(lone);
    expect(head.startsWith('T: x')).toBe(true);
    expect(tail).toBe('z'.repeat(95));
  });

  it('returns the tool name alone for an empty or control-only target', () => {
    expect(buildPurpose('Bash', '')).toBe('Bash');
    expect(buildPurpose('Bash', '\u0000\n')).toBe('Bash');
  });

  it('shows `echo hola` once when tool and target are equal', () => {
    expect(buildPurpose('echo hola', 'echo hola')).toBe('echo hola');
  });

  it('keeps `X: Y` when tool and target differ', () => {
    expect(buildPurpose('Bash', 'echo hola')).toBe('Bash: echo hola');
  });

  it('shows the end of the target when the tool name has 256+ units', () => {
    const text = buildPurpose('t'.repeat(300), `${'m'.repeat(300)}FINAL`);
    expect(text.length).toBeLessThanOrEqual(256);
    expect(text).toContain(SHORTENED_MARKER);
    expect(text.startsWith('tttt')).toBe(true);
    expect(text.endsWith('mmmFINAL')).toBe(true);
  });

  it('does not split a surrogate pair or an escape when shortening', () => {
    const emoji = buildPurpose('TT', '😀'.repeat(200));
    expect(emoji.length).toBeLessThanOrEqual(256);
    expect(emoji).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
    const hidden = buildPurpose('TT', '\u202E'.repeat(100));
    expect(hidden.length).toBeLessThanOrEqual(256);
    expect(hidden.replace(/<U\+202E>/g, '').replace(SHORTENED_MARKER, '').replace('TT: ', '')).toBe('');
  });
});
