import { describe, expect, it } from 'vitest';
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

  it('truncates longer text to 256 characters ending with an ellipsis', () => {
    const text = buildPurpose('mcp__server__tool', 'y'.repeat(1000));
    expect(text).toHaveLength(256);
    expect(text.endsWith('…')).toBe(true);
    expect(text.startsWith('mcp__server__tool: ')).toBe(true);
  });

  it('truncates a very long tool name and keeps it at the start', () => {
    const tool = 'a'.repeat(400);
    const text = buildPurpose(tool, 'x');
    expect(text).toHaveLength(256);
    expect(text).toBe('a'.repeat(256));
  });

  it('returns a 256-character tool name whole, without target or ellipsis', () => {
    const tool = 'b'.repeat(256);
    expect(buildPurpose(tool, 'x')).toBe(tool);
  });

  it('truncates only the target when the tool name is shorter than 256', () => {
    const tool = 'c'.repeat(255);
    expect(buildPurpose(tool, 'x')).toBe(`${tool}…`);
  });

  it('does not split a surrogate pair when truncating', () => {
    const text = buildPurpose('TT', '😀'.repeat(200));
    expect(text).toHaveLength(255);
    expect(text.endsWith('😀…')).toBe(true);
  });
});
