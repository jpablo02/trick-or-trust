import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { TimeBar } from './TimeBar.js';

afterEach(cleanup);

// Vitest runs with the package root (apps/wallet) as the working directory.
const themeCss = readFileSync(join(process.cwd(), 'src', 'ui', 'theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The width attribute of the fill rect. It is the bar length on a 0 to 100 viewBox. */
const fillWidth = (container: HTMLElement): number => {
  const rect = container.querySelector('rect.time-bar-fill');
  if (rect === null) throw new Error('the Time_Bar has no fill rect');
  return Number(rect.getAttribute('width'));
};

describe('TimeBar (Requirements 2.4, 2.5, 2.9)', () => {
  it('is full at the start of the lifetime', () => {
    const { container } = render(<TimeBar remainingMs={60_000} totalMs={60_000} />);
    expect(fillWidth(container)).toBe(100);
    expect(container.querySelector('.time-bar--low')).toBeNull();
  });

  it('is empty and red once the lifetime has run out', () => {
    const { container } = render(<TimeBar remainingMs={-1_000} totalMs={60_000} />);
    expect(fillWidth(container)).toBe(0);
    expect(container.querySelector('.time-bar--low')).not.toBeNull();
  });

  it('is decorative', () => {
    const { container } = render(<TimeBar remainingMs={30_000} totalMs={60_000} />);
    expect(container.querySelector('.time-bar')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('changes the fill width between clock ticks as time runs down', () => {
    const { container, rerender } = render(<TimeBar remainingMs={60_000} totalMs={60_000} />);
    const before = fillWidth(container);
    rerender(<TimeBar remainingMs={59_000} totalMs={60_000} />);
    const after = fillWidth(container);
    expect(after).toBeLessThan(before);
    expect(after).toBeCloseTo((59_000 / 60_000) * 100, 6);
  });

  it('uses no style attribute on the bar, the SVG or the fill', () => {
    const { container } = render(<TimeBar remainingMs={30_000} totalMs={60_000} />);
    expect(container.querySelector('[style]')).toBeNull();
  });

  it.each([
    [60_000, 60_000, 100, false],
    [30_000, 60_000, 50, false],
    [18_000, 60_000, 30, false],
    [12_001, 60_000, (12_001 / 60_000) * 100, false],
    [12_000, 60_000, 20, true],
    [1, 60_000, (1 / 60_000) * 100, true],
    [-5_000, 60_000, 0, true],
    [10_000, 0, 0, true],
  ])('remaining %i of %i gives width %d, low %s', (remainingMs, totalMs, width, low) => {
    const { container } = render(<TimeBar remainingMs={remainingMs} totalMs={totalMs} />);
    expect(fillWidth(container)).toBeCloseTo(width, 6);
    expect(container.querySelector('.time-bar--low') !== null).toBe(low);
  });
});

describe('Time_Bar and approval moment CSS (Requirements 2.4, 2.5, 2.6, 2.8, 4.1)', () => {
  it('has no 5% step classes and no width transition, so the fill follows the rect width', () => {
    expect(themeCss).not.toMatch(/\.time-bar-fill--\d+/);
    expect(themeCss).not.toMatch(/transition:\s*width/);
  });

  it('turns the low fill red', () => {
    expect(themeCss).toMatch(/\.time-bar--low \.time-bar-fill\s*\{[^}]*fill:\s*var\(--color-error\)/);
  });

  it('drops the seal from 2.3 times size and -28 deg to 1 time size and -12 deg in about 0.55 s', () => {
    expect(themeCss).toMatch(/\.seal-stamp\s*\{[^}]*animation:\s*seal-drop\s+0?\.55s/);
    expect(themeCss).toMatch(/@keyframes seal-drop\s*\{[^}]*scale\(2\.3\)\s+rotate\(-28deg\)/);
    expect(themeCss).toMatch(/@keyframes seal-drop\s*\{[\s\S]*?scale\(1\)\s+rotate\(-12deg\)/);
  });

  it('moves the sheet 3 px down and back once the seal has landed', () => {
    expect(themeCss).toMatch(/\.sheet--thud\s*\{[^}]*animation:\s*sheet-thud\s+0?\.25s[^}]*0?\.55s/);
    expect(themeCss).toMatch(/@keyframes sheet-thud\s*\{[\s\S]*?translateY\(3px\)/);
  });

  it('raises the shield in about 0.45 s', () => {
    expect(themeCss).toMatch(/\.sheet-shield\s*\{[^}]*animation:\s*shield-rise\s+0?\.45s/);
    expect(themeCss).toContain('@keyframes shield-rise');
  });

  it('shows the final look with no animation under reduced motion', () => {
    expect(themeCss).not.toMatch(/\.time-bar[^{}]*\{[^}]*transition:/);
    expect(themeCss).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{[^@]*?\.seal-stamp[^@]*?\.sheet--thud[^@]*?\.sheet-shield[^@]*?animation:\s*none;/,
    );
  });
});
