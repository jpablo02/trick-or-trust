import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Vitest runs with the package root (apps/wallet) as the working directory.
const css = readFileSync(join(process.cwd(), 'src', 'ui', 'theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function token(name: string): string {
  const m = new RegExp(`--${name}\\s*:\\s*([^;]+);`).exec(css);
  if (m === null) throw new Error(`missing token --${name}`);
  return (m[1] as string).trim();
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (m === null) throw new Error(`not a #rrggbb color: ${hex}`);
  const n = parseInt(m[1] as string, 16);
  const lin = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (lin[0] as number) + 0.7152 * (lin[1] as number) + 0.0722 * (lin[2] as number);
}

function contrast(fg: string, bg: string): number {
  const a = luminance(token(fg));
  const b = luminance(token(bg));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe('theme contrast (Requirement 14.7)', () => {
  // [foreground, background] pairs used for body text.
  const body: Array<[string, string]> = [
    ['color-text', 'color-bg'],
    ['color-text', 'color-surface'],
    ['color-text', 'color-surface-raised'],
    ['color-text-muted', 'color-bg'],
    ['color-text-muted', 'color-surface'],
    ['color-on-pumpkin', 'color-pumpkin'],
    ['color-on-ghost', 'color-ghost'],
    ['color-warning-text', 'color-warning-bg'],
    ['color-error', 'color-bg'],
    ['color-error', 'color-surface'],
    ['color-slime', 'color-bg'],
    ['color-text', 'color-card'],
    ['color-text-muted', 'color-card'],
    ['color-accent', 'color-card'],
    ['color-on-accent', 'color-accent'],
    ['color-on-positive', 'color-positive'],
    ['color-positive', 'color-card'],
  ];
  it.each(body)('body text %s on %s is at least 4.5:1', (fg, bg) => {
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });

  // Large text (headings, 1.5rem) and non-text UI parts need 3:1.
  const large: Array<[string, string]> = [
    ['color-pumpkin', 'color-bg'],
    ['color-pumpkin', 'color-surface'],
    ['color-focus', 'color-bg'],
    ['color-ghost', 'color-surface'],
  ];
  it.each(large)('large text or UI part %s on %s is at least 3:1', (fg, bg) => {
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(3);
  });

  it('keeps headings at the large-text size (at least 24px)', () => {
    expect(token('font-size-large')).toBe('1.5rem');
  });
});

describe('theme target sizes and assets (Requirements 14.1, 14.2)', () => {
  it('sets the minimum touch target to at least 48px', () => {
    const px = Number.parseFloat(token('target-min'));
    expect(token('target-min')).toMatch(/px$/);
    expect(px).toBeGreaterThanOrEqual(48);
  });

  it('applies the minimum width and height to every interactive control', () => {
    const rule = /([^{}]+)\{([^}]*)\}/g;
    const found = [...css.matchAll(rule)].find(
      (m) => /(^|,)\s*button\s*(,|$)/.test(m[1] as string) && /min-height\s*:\s*var\(--target-min\)/.test(m[2] as string),
    );
    expect(found).toBeDefined();
    const selectors = (found?.[1] as string).split(',').map((s) => s.trim());
    for (const sel of ['button', '.btn', 'input', 'select', 'textarea', "[role='button']"]) {
      expect(selectors).toContain(sel);
    }
    expect(found?.[2]).toMatch(/min-width\s*:\s*var\(--target-min\)/);
  });

  it('prevents horizontal scrolling', () => {
    expect(css).toMatch(/overflow-x\s*:\s*hidden/);
  });

  it('uses no external assets, fonts or imports', () => {
    expect(css).not.toMatch(/@import|@font-face|url\(|https?:\/\//i);
  });
});

describe('video design tokens (Requirements 1.1 to 1.5)', () => {
  it.each([
    ['color-bg', '#17141c'],
    ['color-text', '#f4f1f8'],
    ['color-text-muted', '#b9b2c4'],
    ['color-card', '#241f2b'],
    ['color-accent', '#ff9a4d'],
    ['color-on-accent', '#24140a'],
    ['color-positive', '#7df29b'],
  ])('%s is %s', (name, value) => {
    expect(token(name).toLowerCase()).toBe(value);
  });

  it('sets card radius, button size and content width', () => {
    expect(token('radius-card')).toBe('22px');
    expect(token('button-height')).toBe('54px');
    expect(token('content-max-width')).toBe('480px');
  });

  it('defines the shared video classes', () => {
    for (const cls of ['.shell', '.card-v2', '.card-positive', '.card-dimmed', '.sheet', '.sheet-handle', '.sheet-backdrop', '.pill', '.pill-positive', '.pill-muted', '.tab-bar', '.tab', '.btn-video-primary', '.btn-video-secondary', '.figure-amount', '.mono', '.fingerprint-display']) {
      expect(css).toContain(cls + ' {');
    }
    expect(css).toMatch(/\[aria-pressed='true'\]/);
  });
});